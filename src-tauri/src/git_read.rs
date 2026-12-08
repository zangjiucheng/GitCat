//! Read side of GitCat: open a repository and walk its commit DAG with libgit2.
//!
//! Reads only — mutations will go through the git CLI later (read/write split).

use git2::{Oid, Repository, Sort};
use std::collections::HashMap;

use crate::model::RefChip;

/// A raw commit pulled from the object DB, before layout.
#[derive(Clone)]
pub struct RawCommit {
    pub id: Oid,
    pub parents: Vec<Oid>,
    pub subject: String,
    pub author: (String, String, i64),
    pub committer: (String, String, i64),
}

pub struct RepoRead {
    pub commits: Vec<RawCommit>,
    /// oid (as string) -> ref chips pointing at that commit
    pub refs: HashMap<String, Vec<RefChip>>,
}

/// Walk commits reachable from all branches + HEAD, most-recent first — or,
/// when `visible_local`/`visible_remote` are `Some`, only from the NAMED
/// local/remote branches + HEAD (the current branch always stays reachable
/// regardless of the filter — see [`push_head`]'s own call below). Drives
/// `on_commit` once per commit as the revwalk produces it, INSTEAD of
/// collecting a `Vec` up front — the streaming graph-load command
/// (`commands::stream_graph`) interleaves layout and batch emission with the
/// walk itself this way, rather than paying the full walk's latency before
/// anything can be shown. Returning `false` from `on_commit` stops the walk
/// early (a cap, or a superseded/cancelled load — see `GraphLoadState`).
/// `on_commit`'s second argument is the SAME ref-chips map this function
/// itself returns at the end (built once, upfront, before the walk even
/// starts) — passed in too so a per-commit streaming caller (`commands::
/// stream_graph`) can look up `refs.get(&sha)` inline while building each
/// row's `CommitMeta`, without waiting for the whole walk to finish first.
///
/// `visible_local`/`visible_remote` are INDEPENDENT, each its own `None`
/// ("no filter for this kind — walk every branch of it, today's default") or
/// `Some` ("only these named branches of this kind" — an empty slice means
/// "none of this kind"). They are NOT required to agree: filtering local
/// branches while leaving every remote branch visible (or vice versa) is a
/// legitimate, expected combination, not an edge case.
///
/// [`push_head`]: git2::Revwalk::push_head
pub fn walk_repo(
    path: &str,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
    mut on_commit: impl FnMut(RawCommit, &HashMap<String, Vec<RefChip>>) -> bool,
) -> Result<HashMap<String, Vec<RefChip>>, git2::Error> {
    let repo = crate::trust::open_repo(path)?;

    // --- ref chips: map each commit oid to the refs pointing at it ---
    let mut refs = collect_refs(&repo);
    filter_hidden_chips(&mut refs, visible_local, visible_remote);

    // --- revwalk: topological + time, seeded from every branch tip + HEAD,
    // or only the selected ones when a filter is active — independently per
    // kind, see this function's own doc comment ---
    let mut walk = repo.revwalk()?;
    walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;
    match visible_local {
        // push_glob peels refs to their commit target; ignore globs that match nothing.
        None => {
            let _ = walk.push_glob("refs/heads/*");
        }
        Some(names) => {
            // push_ref on a stale/renamed/deleted branch name is ignored,
            // same tolerance push_glob already has for "matches nothing" —
            // a filter referencing a since-deleted branch shouldn't error.
            for name in names {
                let _ = walk.push_ref(&format!("refs/heads/{name}"));
            }
        }
    }
    match visible_remote {
        None => {
            let _ = walk.push_glob("refs/remotes/*");
        }
        Some(names) => {
            for name in names {
                let _ = walk.push_ref(&format!("refs/remotes/{name}"));
            }
        }
    }
    // Always pushed, filter or not — the current branch's commits must stay
    // reachable even if its own name isn't in the (or is explicitly excluded
    // from the) visible set.
    let _ = walk.push_head();

    for oid in walk {
        let oid = oid?;
        let c = repo.find_commit(oid)?;
        let a = c.author();
        let cm = c.committer();
        let raw = RawCommit {
            id: oid,
            parents: c.parent_ids().collect(),
            subject: c.summary().unwrap_or("").to_string(),
            author: (
                a.name().unwrap_or("").to_string(),
                a.email().unwrap_or("").to_string(),
                a.when().seconds(),
            ),
            committer: (
                cm.name().unwrap_or("").to_string(),
                cm.email().unwrap_or("").to_string(),
                cm.when().seconds(),
            ),
        };
        if !on_commit(raw, &refs) {
            break;
        }
    }

    Ok(refs)
}

/// Collect up to `limit` commits into a `Vec` — the pre-streaming shape,
/// reimplemented as a thin wrapper over [`walk_repo`] so every existing
/// caller/test keeps working unchanged. Prefer `walk_repo` directly for new
/// code that can process commits as they arrive instead of waiting for the
/// whole (capped) walk to finish.
pub fn read_repo(
    path: &str,
    limit: usize,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
) -> Result<RepoRead, git2::Error> {
    let mut commits = Vec::with_capacity(limit.min(4096));
    let refs = walk_repo(path, visible_local, visible_remote, |c, _refs| {
        commits.push(c);
        commits.len() < limit
    })?;
    Ok(RepoRead { commits, refs })
}

/// Drop `"branch"`/`"remote"` chips for names NOT in the visible set —
/// independently per kind (a no-op for `"branch"` chips specifically when
/// `visible_local` is `None`, regardless of `visible_remote`'s own state,
/// and vice versa — see `read_repo`'s own doc comment on why the two are
/// independent). `"head"`/`"tag"` chips are never touched: HEAD's own chip
/// is unaffected by definition (the current branch is always visible), and
/// tags were never part of this filter's scope — they aren't walk roots
/// either, filtered or not. This keeps a hidden branch's label from
/// lingering on some ancestor commit that's still reachable via a visible
/// branch/HEAD.
pub(crate) fn filter_hidden_chips(
    refs: &mut HashMap<String, Vec<RefChip>>,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
) {
    if visible_local.is_none() && visible_remote.is_none() {
        return; // fast path: neither kind is filtered
    }
    let local_set: Option<std::collections::HashSet<&str>> =
        visible_local.map(|v| v.iter().map(String::as_str).collect());
    let remote_set: Option<std::collections::HashSet<&str>> =
        visible_remote.map(|v| v.iter().map(String::as_str).collect());
    for chips in refs.values_mut() {
        chips.retain(|c| match c.t.as_str() {
            "branch" => local_set.as_ref().is_none_or(|s| s.contains(c.n.as_str())),
            "remote" => remote_set.as_ref().is_none_or(|s| s.contains(c.n.as_str())),
            _ => true, // "head" | "tag" (or any future kind) — always keep
        });
    }
}

/// Full oids of the exact refs [`walk_repo`] seeds its revwalk from — visible
/// local branches (or every `refs/heads/*` when unfiltered) + visible remotes
/// (or every `refs/remotes/*`), each peeled to its commit. NOT HEAD and NOT
/// tags: HEAD is handled separately by the caller and tags never seed the walk.
/// Mirrors [`walk_repo`]'s own `push_glob`/`push_ref` selection exactly, so the
/// incremental-refresh gates compare against the same set the graph loads from.
/// Stale/deleted branch names in a filter are silently skipped, same tolerance
/// `push_ref` already has there.
pub(crate) fn seed_tip_oids(
    repo: &Repository,
    visible_local: Option<&[String]>,
    visible_remote: Option<&[String]>,
) -> Vec<Oid> {
    let mut out = Vec::new();
    let push_named = |refname: &str, out: &mut Vec<Oid>| {
        if let Ok(r) = repo.find_reference(refname) {
            if let Ok(c) = r.peel_to_commit() {
                out.push(c.id());
            }
        }
    };
    match visible_local {
        None => {
            if let Ok(globs) = repo.references_glob("refs/heads/*") {
                for r in globs.flatten() {
                    if let Ok(c) = r.peel_to_commit() {
                        out.push(c.id());
                    }
                }
            }
        }
        Some(names) => {
            for name in names {
                push_named(&format!("refs/heads/{name}"), &mut out);
            }
        }
    }
    match visible_remote {
        None => {
            if let Ok(globs) = repo.references_glob("refs/remotes/*") {
                for r in globs.flatten() {
                    if let Ok(c) = r.peel_to_commit() {
                        out.push(c.id());
                    }
                }
            }
        }
        Some(names) => {
            for name in names {
                push_named(&format!("refs/remotes/{name}"), &mut out);
            }
        }
    }
    out
}

pub(crate) fn collect_refs(repo: &Repository) -> HashMap<String, Vec<RefChip>> {
    let mut map: HashMap<String, Vec<RefChip>> = HashMap::new();

    // Which branch is HEAD on? -> that ref chip is styled "head".
    let head_name = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()));

    if let Ok(refs) = repo.references() {
        for r in refs.flatten() {
            // Peel to the commit this ref ultimately points at (handles annotated tags).
            let oid = match r.peel_to_commit() {
                Ok(c) => c.id(),
                Err(_) => continue,
            };
            let full = r.name().unwrap_or("");
            let (label, kind) = classify_ref(full, head_name.as_deref());
            if label.is_empty() {
                continue;
            }
            map.entry(oid.to_string())
                .or_default()
                .push(RefChip { n: label, t: kind });
        }
    }

    // Every downstream consumer (the canvas's "primary" chip — refs[0] — and
    // its "all tags" chip row, the detail panel's ref-chip list, and ⌘K's ref
    // index) trusts THIS order and never re-sorts on its own — see this
    // function's own doc note in the module header. Without an explicit sort
    // here, a commit with multiple refs came out in `Repository::references`'s
    // own iteration order (roughly alphabetical by full refname), which is an
    // accident of libgit2, not a meaningful priority. Sorted once, here, so
    // every consumer gets it for free: tag, then the checked-out branch
    // ("head"), then any other local branch, then remote-tracking refs.
    // `sort_by_key` is stable — multiple refs of the same kind (e.g. two
    // tags) keep their original relative order rather than shuffling.
    for chips in map.values_mut() {
        chips.sort_by_key(|c| ref_kind_priority(&c.t));
    }

    map
}

fn ref_kind_priority(kind: &str) -> u8 {
    match kind {
        "tag" => 0,
        "head" => 1,
        "branch" => 2,
        "remote" => 3,
        _ => 4,
    }
}

fn classify_ref(full: &str, head_name: Option<&str>) -> (String, String) {
    if let Some(name) = full.strip_prefix("refs/heads/") {
        let kind = if Some(name) == head_name { "head" } else { "branch" };
        (name.to_string(), kind.to_string())
    } else if let Some(name) = full.strip_prefix("refs/remotes/") {
        // drop the trailing HEAD symrefs like origin/HEAD
        if name.ends_with("/HEAD") {
            (String::new(), String::new())
        } else {
            (name.to_string(), "remote".to_string())
        }
    } else if let Some(name) = full.strip_prefix("refs/tags/") {
        (name.to_string(), "tag".to_string())
    } else {
        (String::new(), String::new())
    }
}
