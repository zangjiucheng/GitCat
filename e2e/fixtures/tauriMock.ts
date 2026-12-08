// Playwright fixture that makes the Svelte frontend believe it's running
// inside the real Tauri webview, backed by a disposable on-disk git repo
// instead of the real src-tauri/git2 backend.
//
// WHY a mock instead of driving the real compiled app: Playwright drives
// Chromium/Firefox/WebKit, not Tauri's native webview — there's no
// Playwright<->Tauri bridge. Full end-to-end coverage of the actual Rust
// backend belongs to a `tauri-driver`-based suite (not implemented here);
// this harness instead runs the real Svelte UI in a real browser and swaps
// only the IPC boundary (`@tauri-apps/api/core`'s `invoke`, which — per
// node_modules/@tauri-apps/api/core.js — is just
// `window.__TAURI_INTERNALS__.invoke(cmd, args)`) for handlers that shell
// out to a real `git` binary against a TempRepo fixture.
//
// SCOPE / LIMITATION: the real `load_graph` returns almost immediately (null);
// history arrives as `"graph-batch"` events (see legacy/main.ts's
// startGraphStream/onGraphBatch). This mock mirrors that protocol: the Node
// handler builds one simplified batch, and the page-side invoke wrapper emits
// it on `"graph-batch"` after `load_graph` resolves. Lane/color/gap layout is a
// genuine DAG algorithm in src-tauri/src/layout.rs — reimplementing it here
// would just be a second, drifting copy. The batch below is deliberately
// single-lane (real commits, real shas, real refs — no real multi-lane merge
// geometry). That's enough to assert on DOM text (detail hero, sidebar refs)
// but NOT on visual lane/merge-graph placement — tests that need the latter
// should go through the real app instead.
//
// Add a new command by adding a `case` in `makeInvokeHandler` below; an
// unhandled command throws immediately with the missing command's name
// rather than hanging, so a test's first failure always points at the gap.
import { test as base, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TempRepo } from "./tempRepo";

// One recorded invoke — command name plus its raw args — pushed by the
// staging-command cases below so a spec can assert "the mock backend
// received the expected command with the expected arguments" without the
// mock having to actually replay the mutation against the fixture repo (see
// RecordedCall's own case-by-case doc comments: these handlers deliberately
// return a plausible canned WorkdirResult rather than shelling out to git,
// same "answer the read paths honestly, stub the rest" spirit as e.g.
// `conflict_status`/`bisect_status` above — a real mutation would also need
// staging.ts's `stage_all`/`discard_file` etc. to be replayed exactly right
// by a second, drifting implementation here, which is exactly what this
// mock's own file header warns against for the graph/layout case).
export type RecordedCall = { cmd: string; args: any };

// The streaming fetch/pull/push (#133) don't resolve on their own: each parks
// here until the spec either cancels it (`job_cancel` resolves it as a
// cancelled RemoteResult) or finishes it (`window.__e2eFinishSync()`), so the
// progress modal can be looked at while "git is running".
type SyncKind = "fetch" | "pull" | "push";
type PendingSync = { pending: { kind: SyncKind; resolve: (r: unknown) => void } | null };

const SYNC_OK_MESSAGE: Record<SyncKind, string> = {
  fetch: "Fetched all remotes.",
  pull: "Already up to date.",
  push: "Pushed main.",
};

type RefChip = { n: string; t: "head" | "branch" | "remote" | "tag" };
type CommitRow = {
  sha: string;
  parents: string[];
  subject: string;
  an: { n: string; e: string; t: number };
  cm: { n: string; e: string; t: number };
};

const FS = "\x1f"; // unit separator — won't collide with real commit text

function log(repo: TempRepo): CommitRow[] {
  const raw = repo.git(
    "log",
    "--all",
    "--date-order",
    `--format=%H${FS}%P${FS}%s${FS}%an${FS}%ae${FS}%at${FS}%cn${FS}%ce${FS}%ct`,
  );
  if (!raw) return [];
  return raw.split("\n").map((line) => {
    const [sha, parents, subject, an, ae, at, cn, ce, ct] = line.split(FS);
    return {
      sha,
      parents: parents ? parents.split(" ") : [],
      subject,
      an: { n: an, e: ae, t: Number(at) },
      cm: { n: cn, e: ce, t: Number(ct) },
    };
  });
}

function refsBySha(repo: TempRepo): Map<string, RefChip[]> {
  const head = repo.git("symbolic-ref", "-q", "--short", "HEAD").trim() || null;
  const raw = repo.git("for-each-ref", "--format=%(objectname)%09%(refname)");
  const map = new Map<string, RefChip[]>();
  for (const line of raw ? raw.split("\n") : []) {
    const [sha, refname] = line.split("\t");
    let chip: RefChip | null = null;
    if (refname.startsWith("refs/heads/")) {
      const name = refname.slice("refs/heads/".length);
      chip = { n: name, t: name === head ? "head" : "branch" };
    } else if (refname.startsWith("refs/remotes/")) {
      chip = { n: refname.slice("refs/remotes/".length), t: "remote" };
    } else if (refname.startsWith("refs/tags/")) {
      chip = { n: refname.slice("refs/tags/".length), t: "tag" };
    }
    if (!chip) continue;
    const list = map.get(sha) ?? [];
    list.push(chip);
    map.set(sha, list);
  }
  return map;
}

// One final GraphBatch for the whole fixture history — deliberately
// single-lane (see file header's SCOPE note). Shape matches model.rs's
// GraphBatch (camelCase), not the old one-shot GraphData `load_graph` used
// to return.
function graphBatch(repo: TempRepo, requestId: number) {
  const rows = log(repo);
  const chips = refsBySha(repo);
  const n = rows.length;
  return {
    generation: requestId,
    rows: rows.map((r) => ({
      sha: r.sha.slice(0, 7),
      subject: r.subject,
      an: r.an,
      cm: r.cm,
      refs: chips.get(r.sha) ?? [],
      merge: r.parents.length > 1,
      // Fixture walks are tiny; treating every row as a HEAD ancestor is
      // enough for the detail-hero / canvas path the e2e suite asserts on.
      ancestor: true,
    })),
    oids: rows.map((r) => r.sha),
    lane: rows.map(() => 0),
    color: rows.map(() => 0),
    merge: rows.map((r) => (r.parents.length > 1 ? 1 : 0)),
    gapCounts: rows.map(() => 0),
    gapTop: [],
    gapBot: [],
    gapColor: [],
    ncol: 7,
    laneCount: 1,
    totalSoFar: n,
    done: true,
    elapsedMs: 0,
    error: null,
    truncated: false,
    fold: false,
  };
}

function listRefs(repo: TempRepo) {
  const head = (repo.git("symbolic-ref", "-q", "--short", "HEAD").trim() || null) as string | null;
  const localsRaw = repo.git("for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/heads/");
  const locals = (localsRaw ? localsRaw.split("\n") : []).map((line) => {
    const [name, sha] = line.split("\t");
    return { name, sha, ahead: null, behind: null };
  });
  const remotesRaw = repo.git("for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/remotes/");
  const remotes = (remotesRaw ? remotesRaw.split("\n").filter(Boolean) : []).map((line) => {
    const [name, sha] = line.split("\t");
    return { name, sha };
  });
  const tagsRaw = repo.git("for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/tags/");
  const tags = (tagsRaw ? tagsRaw.split("\n").filter(Boolean) : []).map((line) => {
    const [name, sha] = line.split("\t");
    return { name, sha };
  });
  return { head, locals, remotes, tags };
}

// `TempRepo.git()` (tempRepo.ts) trims the ENTIRE command output — leading
// and trailing. That's harmless for the other read helpers in this file
// (log/refs/numstat output never starts with meaningful whitespace), but
// `git status --porcelain`'s own format is "XY path", where an unstaged-ONLY
// change reports X as a literal space (" M path"). If that happens to be the
// very FIRST line of the whole command's output — an unstaged-only change
// that sorts first alphabetically, e.g. plain "README.md" ahead of a "docs/"
// entry — `.trim()` eats that leading space, shifting the whole line left by
// one and corrupting both the status char AND the first letter of the path
// (" M README.md" -> "M README.md", parsed as X='M' Y=' ' path="EADME.md").
// Shelling out here directly (bypassing TempRepo.git()) and trimming only
// the trailing newline `git` always appends avoids that.
function gitStatusPorcelain(repo: TempRepo, ...args: string[]): string {
  return execFileSync("git", ["status", ...args], { cwd: repo.dir, encoding: "utf8" }).replace(/\r?\n+$/, "");
}

function workdirStatus(repo: TempRepo) {
  // `-uall`: without it, `git status --porcelain` collapses an entirely
  // untracked directory into one "?? dir/" line instead of listing its files
  // individually — the real backend (git2's status API) does NOT collapse
  // like that, so a fixture repo with an untracked file inside a new folder
  // needs this to match: buildWdTree (workdir.svelte.ts) would otherwise
  // build a "dir/" node containing one file with an empty name instead of the
  // real per-file tree, and "stage a whole folder" would target the wrong
  // (shallower) path.
  const porcelain = gitStatusPorcelain(repo, "--porcelain=v1", "-uall");
  const staged: any[] = [];
  const unstaged: any[] = [];
  for (const line of porcelain ? porcelain.split("\n") : []) {
    const x = line[0], y = line[1], path = line.slice(3);
    if (x !== " " && x !== "?") staged.push({ path, status: x });
    if (y !== " ") unstaged.push({ path, status: y === "?" ? "?" : y });
  }
  const head = repo.git("symbolic-ref", "-q", "--short", "HEAD").trim() || null;
  return { staged, unstaged, conflicted: 0, branch: head, hasStash: false };
}

// Minimal unified-diff -> hunks parser for `workdir_file_diff`'s canned
// FileChange. Not exercised by any staging spec today (every test drives the
// stage/unstage/discard/commit/stash buttons directly, which stopPropagation
// past the file row's own onclick — see workdir.svelte.ts's WdTreeFile
// rendering), but a real repo fixture with real staged/unstaged content makes
// it cheap to answer honestly rather than throwing, in case a future test
// does click into a file's diff.
function parseHunks(diffText: string) {
  const hunks: { header: string; lines: { kind: string; oldNo: number | null; newNo: number | null; text: string }[] }[] = [];
  let cur: (typeof hunks)[number] | null = null;
  let oldNo = 0,
    newNo = 0;
  for (const line of diffText ? diffText.split("\n") : []) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      cur = { header: line, lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("+")) cur.lines.push({ kind: "+", oldNo: null, newNo: newNo++, text: line.slice(1) });
    else if (line.startsWith("-")) cur.lines.push({ kind: "-", oldNo: oldNo++, newNo: null, text: line.slice(1) });
    else if (line.startsWith(" ")) cur.lines.push({ kind: " ", oldNo: oldNo++, newNo: newNo++, text: line.slice(1) });
    // other prefixes ("\ No newline at end of file", etc.) carry no line info
  }
  return hunks;
}

function workdirFileDiff(repo: TempRepo, file: string, staged: boolean) {
  let raw = "";
  try {
    raw = staged ? repo.git("diff", "--cached", "-U3", "--", file) : repo.git("diff", "-U3", "--", file);
  } catch {
    raw = "";
  }
  let hunks = parseHunks(raw);
  let binary = false;
  // An untracked file has nothing for plain `git diff` to show — synthesize a
  // single "every line added" hunk from its on-disk content instead, mirroring
  // how the real backend treats a new file's diff.
  if (!hunks.length && !staged) {
    try {
      const content = readFileSync(join(repo.dir, file), "utf8");
      const lines = content.length ? content.replace(/\n$/, "").split("\n") : [];
      if (lines.length) {
        hunks = [
          {
            header: `@@ -0,0 +1,${lines.length} @@`,
            lines: lines.map((text, i) => ({ kind: "+" as const, oldNo: null, newNo: i + 1, text })),
          },
        ];
      }
    } catch {
      binary = true;
    }
  }
  return {
    path: file,
    oldPath: null,
    status: "M",
    additions: hunks.reduce((a, h) => a + h.lines.filter((l) => l.kind === "+").length, 0),
    deletions: hunks.reduce((a, h) => a + h.lines.filter((l) => l.kind === "-").length, 0),
    binary,
    truncated: false,
    lang: "",
    hunks,
  };
}

// `git stash list --format=%gd\x01%H\x01%gs` — mirrors the real backend's own
// format string (see bindings.ts's stash_list doc comment) so a stash created
// by a real `git stash push` (not this mock — see stash_save's own doc
// comment) still lists correctly.
function stashList(repo: TempRepo) {
  const SEP = "\x01";
  let raw = "";
  try {
    raw = repo.git("stash", "list", `--format=%gd${SEP}%H${SEP}%gs`);
  } catch {
    raw = "";
  }
  if (!raw) return [];
  return raw.split("\n").map((line) => {
    const [gd, sha, subject] = line.split(SEP);
    const m = /stash@\{(\d+)\}/.exec(gd);
    return { index: m ? Number(m[1]) : 0, sha, branch: null, message: subject };
  });
}

// Mirrors signature.rs's commit_signature: git's own %G? verdict. The e2e temp
// repos are unsigned, so in practice this is always { status: "none" }.
function commitSignature(repo: TempRepo, sha: string) {
  const code = repo.git("log", "-1", "--no-show-signature", "--format=%G?", sha).trim();
  // Mirrors signature.rs's map_sig_code.
  const status =
    code === "N" || code === "" ? "none"
    : code === "G" ? "good"
    : code === "U" ? "untrusted"
    : code === "X" || code === "Y" ? "expired"
    : code === "B" || code === "R" ? "bad"
    : "unverified";
  return { sha, status, code, signer: "", key: "", fingerprint: "", detail: "" };
}

function commitDetail(repo: TempRepo, sha: string) {
  const subject = repo.git("log", "-1", "--format=%s", sha);
  const body = repo.git("log", "-1", "--format=%b", sha);
  const numstat = repo.git("show", "--format=", "--numstat", sha);
  const fileTree = (numstat ? numstat.split("\n").filter(Boolean) : []).map((line) => {
    const [add, del, path] = line.split("\t");
    return {
      path,
      oldPath: null,
      status: "modified",
      additions: add === "-" ? 0 : Number(add),
      deletions: del === "-" ? 0 : Number(del),
      binary: add === "-",
      truncated: false,
      lang: "",
      hunks: [],
    };
  });
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    body,
    message: body ? `${subject}\n\n${body}` : subject,
    additions: fileTree.reduce((a, f) => a + f.additions, 0),
    deletions: fileTree.reduce((a, f) => a + f.deletions, 0),
    filesChanged: fileTree.length,
    truncated: false,
    fileTree,
  };
}

// The repositories dashboard is the only way into a repo now: the topbar chip,
// the empty hero and the sidebar all funnel through it (see legacy/main.ts's
// `.repo-pick` handler), and its "+ Add repository…" picker opens whatever it
// adds. So driving a real open means standing in for its persisted
// tracked_repos.json too — one list per test, in memory, no file involved.
function dashboardRepoStatus(repo: TempRepo) {
  const branch = repo.git("symbolic-ref", "-q", "--short", "HEAD").trim() || null;
  // Deliberately still going through TempRepo.git() (not gitStatusPorcelain()
  // above) despite that helper's own doc comment: only `porcelain.length > 0`
  // is read below, as a plain dirty/clean boolean, never a per-line status
  // char or path — the exact two things TempRepo.git()'s blanket `.trim()`
  // can corrupt (see gitStatusPorcelain's doc comment). A stripped leading
  // space still leaves a non-empty string, so this call site is safe as-is.
  const porcelain = repo.git("status", "--porcelain=v1");
  return {
    branch,
    detached: branch === null,
    ahead: null,
    behind: null,
    dirty: porcelain.length > 0,
    conflicted: 0,
    headSha: repo.git("rev-parse", "HEAD"),
    lastSubject: repo.git("log", "-1", "--format=%s"),
    lastCommitTime: Number(repo.git("log", "-1", "--format=%ct")),
  };
}

/** compare.rs's endpoint ordering and counts, from real git. */

// Read-only branch file peek (src-tauri/src/branch_peek.rs). The tree comes
// from git's object database via ls-tree, NOT the working tree, so a spec can
// prove the list reflects the branch even while main stays checked out.
function branchTree(repo: TempRepo, branch: string) {
  const sha = repo.git("rev-parse", branch + "^{commit}");
  const files = repo
    .git("ls-tree", "-r", "-l", "--full-tree", branch)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      return { path: line.slice(tab + 1) };
    })
    .filter((f) => f.path)
    .sort((a, b) => a.path.localeCompare(b.path));
  return { source: branch, sha, files, truncated: false };
}

function branchFileText(repo: TempRepo, branch: string, file: string) {
  const text = execFileSync("git", ["show", `${branch}:${file}`], { cwd: repo.dir, encoding: "utf8" });
  const binary = text.slice(0, 8000).includes("\0");
  const size = Buffer.byteLength(text, "utf8");
  return { text: binary ? "" : text, size, truncated: size > 512 * 1024, binary };
}

function rangeOf(repo: TempRepo, a: string, b: string) {
  const ca = repo.git("rev-parse", a + "^{commit}").trim();
  const cb = repo.git("rev-parse", b + "^{commit}").trim();
  let base: string | null = null;
  try {
    base = repo.git("merge-base", ca, cb).trim();
  } catch {
    base = null; // unrelated histories
  }
  const count = (x: string, y: string) => Number(repo.git("rev-list", "--count", x, "^" + y).trim());
  const aheadA = count(ca, cb);
  const aheadB = count(cb, ca);
  const linear = aheadA === 0 || aheadB === 0;
  const [from, to] = aheadA === 0 ? [ca, cb] : aheadB === 0 ? [cb, ca] : [ca, cb];
  return { from, to, base, linear, ahead: count(to, from), behind: count(from, to) };
}

function makeInvokeHandler(repo: TempRepo, calls: RecordedCall[], sync: PendingSync) {
  // Starts EMPTY on purpose: a test that means to open a repo has to go through
  // the picker like a user does, rather than finding its repo pre-tracked.
  const tracked: { path: string; lastOpenedAt: number | null }[] = [];
  const trackedList = () => tracked.map((t) => ({ ...t }));
  // Plugins installed during THIS test, so list_plugins reflects an install the
  // test just performed. Empty until then, when list_plugins falls back to the
  // canned fixture below — a test that only audits does not have to install.
  const installedPlugins: Record<string, unknown>[] = [];
  // The repo's PinnedState, so a pin or a Focus toggle survives the sidebar's
  // next refresh exactly like the backend's registry row would. The graph the
  // mock streams ignores it (see graphBatch: no folding here).
  const pinned = { refs: [] as string[], focus: false };
  // A blank, always-successful WorkdirResult — every staging mutation below
  // returns a copy of this (with its own `message`), since none of them
  // replay the mutation against the fixture repo (see RecordedCall's doc
  // comment above for why).
  const workdirOk = (message: string) => ({
    ok: true,
    message,
    conflictedFiles: [],
    backupRef: null,
    backupPatch: null,
    droppedStashRef: null,
  });

  return async (cmd: string, args: any): Promise<unknown> => {
    switch (cmd) {
      // @tauri-apps/plugin-dialog's open() — the islands' folder picker. Goes
      // over invoke, unlike legacy/main.ts's raw window.__TAURI__.dialog.open
      // (stubbed separately in installTauriMock below); both have to answer.
      case "plugin:dialog|open": {
        // Two callers, two answers. The repo picker wants a DIRECTORY; the
        // plugin installer wants a plugin.json, and it is the only caller that
        // filters on the json extension — so the filter is what tells them
        // apart rather than a flag the app would have to pass just for tests.
        const filters = (args as { options?: { filters?: { extensions?: string[] }[] } })?.options?.filters ?? [];
        const wantsJson = filters.some((f) => (f.extensions ?? []).includes("json"));
        return wantsJson ? join(repo.dir, "plugin.json") : repo.dir;
      }
      // The Plugins panel renders what a plugin RUNS (#69/#70), so the fixture
      // has to carry real `run` strings and a mutating action — counts would
      // exercise none of what those issues are about. Canned rather than
      // written to disk: nothing here installs anything, and the registry the
      // real command reads lives in the app config dir, not the temp repo.
      // The install-review flow (#69). These read the REAL plugin.json the
      // picker above hands back, rather than returning canned data: the thing
      // under test is that what the review shows is what the file says.
      //
      // Validation is the backend's, not reproduced here — a second copy would
      // drift from read_and_validate_manifest, which is the whole reason the
      // preview command shares it. One check is kept because a test needs it:
      // an unknown key, the rejection #64 added.
      // Toggling and removing an installed entry, so a test can put the panel
      // into a state (disabled) that a later action must not silently undo.
      case "set_plugin_enabled": {
        const { id, enabled } = args as { id: string; enabled: boolean };
        const p = installedPlugins.find((x) => x.id === id);
        if (!p) throw new Error(`err_plugins.no_plugin_with_id\u001f${id}`);
        p.enabled = enabled;
        return null;
      }
      case "remove_plugin": {
        const { id } = args as { id: string };
        const i = installedPlugins.findIndex((x) => x.id === id);
        if (i >= 0) installedPlugins.splice(i, 1);
        return null;
      }
      // #66: re-read an installed entry's manifest from the dir it came from.
      case "update_plugin": {
        const id = (args as { id: string }).id;
        const i = installedPlugins.findIndex((p) => p.id === id);
        if (i < 0) throw new Error(`err_plugins.no_plugin_with_id\u001f${id}`);
        const dir = installedPlugins[i].dir as string;
        const fresh = JSON.parse(readFileSync(join(dir, "plugin.json"), "utf8")) as Record<string, unknown>;
        fresh.dir = dir;
        // The property the backend guarantees and the UI must not undo.
        fresh.enabled = installedPlugins[i].enabled;
        installedPlugins[i] = fresh;
        return fresh;
      }
      case "preview_plugin_manifest":
      case "install_plugin_from_path": {
        const p = (args as { path: string }).path;
        const text = readFileSync(p, "utf8");
        const manifest = JSON.parse(text) as Record<string, unknown> & { id: string };
        const KNOWN = new Set([
          "id", "name", "version", "minGitcatVersion", "description",
          "enabled", "commands", "hooks", "panels", "tama", "lua", "dir",
        ]);
        const unknown = Object.keys(manifest).filter((k) => !KNOWN.has(k));
        if (unknown.length) throw new Error(`err_plugins.manifest_unknown_keys\u001f${unknown.join(", ")}`);
        // `dir` is GitCat-authoritative — the backend always overwrites
        // whatever the manifest claimed with the manifest's own parent.
        manifest.dir = dirname(p);
        if (cmd === "install_plugin_from_path") installedPlugins.push(manifest);
        return manifest;
      }
      case "list_plugins":
        if (installedPlugins.length) return installedPlugins;
        return [
          {
            id: "tidy",
            name: "Tidy",
            version: "1.2.0",
            description: "Housekeeping helpers",
            enabled: true,
            commands: [
              { id: "status", label: "Show status", run: "git status --short", context: "repo", placement: "palette", mutates: false },
              { id: "clean", label: "Clean untracked", run: "git clean -fd -- {repo}", context: "repo", placement: "both", mutates: true },
            ],
            hooks: [{ event: "post-mutation", run: "echo tidied", mutates: false }],
            panels: [],
            lua: null,
            tama: null,
            dir: "/tmp/plugins/tidy",
          },
        ];
      case "list_tracked_repos":
        return trackedList();
      case "add_tracked_repo":
        if (!tracked.some((t) => t.path === args.path)) tracked.push({ path: args.path, lastOpenedAt: null });
        return trackedList();
      case "track_repo_opened": {
        const row = tracked.find((t) => t.path === args.path);
        // Seconds, matching the Rust side's unix-seconds field.
        if (row) row.lastOpenedAt = Math.floor(Date.now() / 1000);
        return trackedList();
      }
      case "dashboard_repo_status":
        return dashboardRepoStatus(repo);
      // The rest of what openRepo() fans out to. Each is a real command whose
      // FAILURE this harness would otherwise be asserting against by accident:
      // every one of these callers catches and console.errors, so a missing
      // handler doesn't fail a test, it just quietly leaves the UI in a state no
      // real repo produces. Answering "nothing to report" keeps the open path
      // honest without reimplementing any of them.
      case "conflict_status":
        return { inProgress: false, op: "", files: [] };
      case "get_visible_branches":
        return { local: null, remote: null, auto: false }; // no filter — show every branch
      case "get_pinned":
        return { refs: [...pinned.refs], focus: pinned.focus }; // starts empty, focus off (openRepo reads it)
      case "set_pinned":
        calls.push({ cmd, args });
        pinned.refs = [...(args.refs as string[])];
        return null;
      case "set_focus_pinned":
        calls.push({ cmd, args });
        pinned.focus = !!args.on;
        return null;
      case "submodule_superproject_chain":
        return []; // not a submodule, so no ancestors
      case "bisect_status":
        return {
          ok: true, inProgress: false, current: null, badRef: null, goodRefs: [],
          remainingRevs: 0, estSteps: 0, firstBad: null, log: [], message: "", backupRef: null,
        };
      // false = "already claimed", which suppresses the one-time Repository
      // Summary modal. It would otherwise cover the UI on the first open of
      // every fixture repo, since each one IS a first open.
      case "claim_repo_summary_first_open":
        return false;
      case "run_hooks":
        return []; // no plugins installed in a fixture repo
      case "branch_merge_status":
        return { defaultBranch: "main", merged: [] };
      case "get_app_info":
        return {
          name: "GitCat",
          version: "0.0.0-e2e",
          description: "",
          authors: [],
          copyright: "",
          website: "",
        };
      // Returns a GraphBatch payload for the page-side invoke wrapper, which
      // emits it on `"graph-batch"` and resolves `load_graph` itself as null
      // (matching commands::load_graph — data never comes back on the invoke).
      case "load_graph":
        return graphBatch(repo, args.requestId);
      case "list_refs":
        return listRefs(repo);
      case "list_snapshots":
        return [];
      case "submodule_status":
        return [];
      case "workdir_status":
        return workdirStatus(repo);
      // TAURI_INVOKE's return value is the RAW payload — bindings.ts's own
      // async wrapper (workdirFileDiff/stashList) does the {status,data}
      // Result-wrapping on top of whatever comes back here, exactly like the
      // pre-existing workdir_status/list_refs cases above already do.
      case "workdir_file_diff":
        return workdirFileDiff(repo, args.file, args.staged);
      // ── staging commands (bindings.ts) ──────────────────────────────────
      // Each records {cmd, args} into `calls` (see RecordedCall's doc comment)
      // and answers with a plausible WorkdirResult, WITHOUT replaying the
      // mutation against the fixture repo. That is deliberate: a staging e2e
      // spec's job is to prove a control is reachable in both panel
      // placements and fires the right command with the right arguments —
      // not to re-verify git plumbing src-tauri/tests already covers, and a
      // second, drifting reimplementation of "what stage_all does to a real
      // index" is exactly the kind of thing this file's own header warns
      // against (see the graph/layout note above).
      case "stage_file":
        calls.push({ cmd, args });
        return workdirOk(`Staged ${args.file}.`);
      case "unstage_file":
        calls.push({ cmd, args });
        return workdirOk(`Unstaged ${args.file}.`);
      case "stage_lines":
        calls.push({ cmd, args });
        return workdirOk("Staged selected lines.");
      case "unstage_lines":
        calls.push({ cmd, args });
        return workdirOk("Unstaged selected lines.");
      case "stage_all":
        calls.push({ cmd, args });
        return workdirOk("Staged all changes.");
      case "unstage_all":
        calls.push({ cmd, args });
        return workdirOk("Unstaged all changes.");
      case "discard_file":
        calls.push({ cmd, args });
        return { ...workdirOk(`Discarded ${args.file}.`), backupPatch: "mock-backup.patch" };
      case "commit":
        calls.push({ cmd, args });
        return workdirOk(args.amend ? "Amended." : "Committed.");
      case "stash_save":
        calls.push({ cmd, args });
        return { ...workdirOk("Stashed."), backupRef: "refs/gitcat-backup/mock" };
      case "stash_list":
        calls.push({ cmd, args });
        return stashList(repo);
      case "commit_detail":
        return commitDetail(repo, args.sha);
      case "commit_signature":
        return commitSignature(repo, args.sha);
      case "watch_repo":
      case "unwatch_repo":
        return null;
      // ── remote sync + running jobs (#133) ───────────────────────────────
      // The silent ops (auto-fetch, resolver flows) just succeed.
      case "fetch":
      case "pull":
      case "push":
        calls.push({ cmd, args });
        return { ok: true, message: SYNC_OK_MESSAGE[cmd as SyncKind], backupRef: null, cancelled: false };
      // The streaming ones park until cancelled or finished — see PendingSync.
      case "fetch_stream":
      case "pull_stream":
      case "push_stream": {
        calls.push({ cmd, args });
        const kind = cmd.replace("_stream", "") as SyncKind;
        return new Promise((resolve) => {
          sync.pending = { kind, resolve };
        });
      }
      case "jobs_list":
        return [];
      // ── branch file peek (read-only) ──────────────────────────────────
      // list_branch_tree/read_branch_file answer from real git objects. The
      // external-open handler records the request and returns a fake temp
      // path WITHOUT writing or launching anything (the real command both
      // writes and calls the opener plugin; e2e must not pop windows).
      case "list_branch_tree":
        return branchTree(repo, args.branch);
      case "read_branch_file":
        return branchFileText(repo, args.branch, args.file);
      case "open_branch_file_externally": {
        calls.push({ cmd, args });
        const { file, branch } = args as { file: string; branch: string };
        const { size } = branchFileText(repo, branch, file);
        return { path: join(repo.dir, ".gitcat-peek", branch, file), size };
      }
      case "open_branch_as_project": {
        calls.push({ cmd, args });
        return { path: join(repo.dir, ".gitcat-peek-wt", args.branch), stale: false, openedWith: "editor" };
      }
      // ── compare (#49) ───────────────────────────────────────────────────
      // Answered with real git against the fixture, in compare.rs's shape and
      // ordering (an ancestor first; a diverged pair in the caller's order).
      // Recorded too, so a spec can assert what the UI asked for. No hunks or
      // line counts: the file list and the endpoints are what specs look at.
      case "commit_range_summary":
      case "commit_range_diff": {
        calls.push({ cmd, args });
        const r = rangeOf(repo, args.a, args.b);
        if (cmd === "commit_range_summary") {
          return {
            from: r.from.slice(0, 7),
            to: r.to.slice(0, 7),
            mergeBase: r.base ? r.base.slice(0, 7) : null,
            linear: r.linear,
            ahead: r.ahead,
            behind: r.behind,
            filesChanged: 0,
            additions: 0,
            deletions: 0,
            commits: [],
            truncated: false,
          };
        }
        const canSinceFork = !r.linear && !!r.base;
        const sinceFork = !!args.sinceFork && canSinceFork;
        const from = sinceFork ? (r.base as string) : r.from;
        const fileTree = repo
          .git("diff", "--name-status", from, r.to)
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [status, path] = l.split("\t");
            return { path, oldPath: null, status, additions: 0, deletions: 0, binary: false, truncated: false, lang: null, hunks: [] };
          });
        return {
          from: from.slice(0, 7),
          to: r.to.slice(0, 7),
          fromOid: from,
          toOid: r.to,
          canSinceFork,
          sinceFork,
          filesChanged: fileTree.length,
          additions: 0,
          deletions: 0,
          truncated: false,
          fileTree,
        };
      }
      // Where a commit is (containment.rs), from real git. The copy search
      // only follows `cherry-pick -x` trailers; the patch-id half is the
      // backend's own (src-tauri/tests/containment.rs).
      case "commit_containment": {
        const sha = repo.git("rev-parse", args.sha + "^{commit}");
        let onHead = true;
        try {
          repo.git("merge-base", "--is-ancestor", sha, "HEAD");
        } catch {
          onHead = false;
        }
        let head: string | null = null;
        try {
          head = repo.git("symbolic-ref", "--short", "-q", "HEAD") || null;
        } catch {
          head = null;
        }
        const refs = repo
          .git("for-each-ref", "--contains=" + sha, "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags")
          .split("\n")
          .filter(Boolean)
          .map((r) =>
            r.startsWith("refs/heads/")
              ? { name: r.slice(11), kind: "local" }
              : r.startsWith("refs/remotes/")
                ? { name: r.slice(13), kind: "remote" }
                : { name: r.slice(10), kind: "tag" },
          );
        let equivalent = null;
        if (!onHead) {
          const hit = repo.git("log", "--format=%H%x09%s", "--fixed-strings", "--grep=cherry picked from commit " + sha, "HEAD").split("\n")[0];
          if (hit) {
            const [h, subject] = hit.split("\t");
            equivalent = { sha: h, subject, how: "trailer" };
          }
        }
        return { onHead, head, refs, totalRefs: refs.length, equivalent, scanCapped: false, patchSkipped: false };
      }
      case "open_diff_tool":
        calls.push({ cmd, args });
        return null;
      // Backend-owned safety settings (safety_settings.rs): already stored, at
      // the defaults, so boot adopts them and changes nothing; pruning by that
      // ("off") policy removes nothing.
      case "safety_settings_get":
        return { settings: { snapshotRetentionMode: "off", snapshotRetentionCount: 25, snapshotRetentionDays: 14 }, stored: true };
      case "safety_settings_set":
        return (args as { settings: unknown }).settings;
      case "prune_snapshots_per_policy":
        return 0;
      case "job_cancel": {
        calls.push({ cmd, args });
        const p = sync.pending;
        if (!p) return false; // nothing running: the benign "already gone" race
        sync.pending = null;
        p.resolve({
          ok: false,
          message: `i18n:err_remote.${p.kind}_cancelled` + (p.kind === "pull" ? "\u001fsnapshot\u001fmock" : ""),
          backupRef: p.kind === "pull" ? "refs/gitcat-backup/mock" : null,
          cancelled: true,
        });
        return true;
      }
      // Tab drag between windows (tab_transfer.rs): this harness is one
      // window, so there is never another tab bar under the cursor.
      case "set_tab_bar_rect":
      case "tab_drag_end":
        return null;
      case "tab_drag_probe":
        return { target: null, origin: null };
      case "pop_out_repo":
        calls.push({ cmd, args });
        return null;
      // @tauri-apps/api/event's listen/unlisten/emit via invoke — unused by the
      // graph stream (that goes through window.__TAURI__.event.listen below).
      // No test here drives these, so they stay inert stubs.
      case "plugin:event|listen":
        return Math.floor(Math.random() * 1e9);
      case "plugin:event|unlisten":
      case "plugin:event|emit":
      case "plugin:event|emit_to":
        return null;
      default:
        throw new Error(
          `e2e Tauri mock: no handler for invoke("${cmd}", ${JSON.stringify(args)}). ` +
            `Add a case in e2e/fixtures/tauriMock.ts's makeInvokeHandler.`,
        );
    }
  };
}

/** Wires the mock Tauri bridge into `page` and returns once the app can see IN_TAURI === true. */
async function installTauriMock(page: Page, repo: TempRepo, calls: RecordedCall[]): Promise<void> {
  const sync: PendingSync = { pending: null };
  await page.exposeFunction("__e2eInvoke", makeInvokeHandler(repo, calls, sync));
  // Lets a spec finish the parked streaming op successfully.
  await page.exposeFunction("__e2eFinishSync", () => {
    const p = sync.pending;
    if (!p) return false;
    sync.pending = null;
    p.resolve({ ok: true, message: SYNC_OK_MESSAGE[p.kind], backupRef: null, cancelled: false });
    return true;
  });
  await page.addInitScript((repoDir: string) => {
    // Skip the first-run setup wizard (src/islands/setupwizard) — it auto-opens
    // over the hero card whenever IN_TAURI is true and no repo is open yet,
    // which would otherwise block every `.repo-pick` click behind its scrim.
    localStorage.setItem("gitcat.setupWizardDismissed", "1");
    const w = window as any;
    // Real listener registry — openRepo()'s graph path registers
    // `listen("graph-batch", …)` and grows BACKEND only from those events.
    // A no-op listen left the canvas empty while sidebar IPC still passed.
    const listeners = new Map<string, Set<(event: { event: string; payload: unknown }) => void>>();
    const emit = (event: string, payload: unknown) => {
      for (const cb of listeners.get(event) ?? []) cb({ event, payload });
    };
    // A spec can set `__e2eHoldGraph = true` to park load_graph's batch instead
    // of emitting it, then call `__e2eReleaseGraph()` — standing in for the
    // real backend's multi-second wait before a big repo's first batch, which
    // is the window the graph-reload spec needs to look at.
    const held: unknown[] = [];
    w.__e2eHoldGraph = false;
    // Lets a spec stand in for the backend's emit_on_main — e.g. the
    // job-started / job-progress events the sync-progress modal listens for.
    w.__e2eEmit = emit;
    w.__e2eReleaseGraph = () => {
      w.__e2eHoldGraph = false;
      for (const b of held.splice(0)) emit("graph-batch", b);
    };
    const invoke = async (cmd: string, args: unknown) => {
      if (cmd === "load_graph") {
        // Node builds the batch; we emit it and resolve null so the frontend
        // exercises the same startGraphStream → onGraphBatch path as production.
        const batch = await w.__e2eInvoke(cmd, args);
        if (w.__e2eHoldGraph) held.push(batch);
        else queueMicrotask(() => emit("graph-batch", batch));
        return null;
      }
      return w.__e2eInvoke(cmd, args);
    };
    w.__TAURI_INTERNALS__ = {
      invoke,
      // Minimal Channel support: nothing in this harness streams over a
      // channel yet (see file header's SCOPE note), so these just need to
      // not throw.
      transformCallback: (_cb?: unknown, _once?: boolean) => Math.floor(Math.random() * 1e9),
      unregisterCallback: (_id: number) => {},
      convertFileSrc: (path: string) => path,
    };
    w.__TAURI__ = {
      core: { invoke },
      event: {
        // legacy/main.ts listens for "graph-batch" (and menu-action /
        // repo-changed). Graph batches are emitted from invoke("load_graph")
        // above; the other events stay unused by this harness.
        listen: async (event: string, cb: (event: { event: string; payload: unknown }) => void) => {
          let set = listeners.get(event);
          if (!set) {
            set = new Set();
            listeners.set(event, set);
          }
          set.add(cb);
          return () => {
            set!.delete(cb);
          };
        },
      },
      dialog: {
        // Stands in for the native "Open a Git repository" folder picker.
        open: async (_opts: unknown) => repoDir,
      },
    };
  }, repo.dir);
}

type Fixtures = {
  repo: TempRepo;
  // Staging commands (see RecordedCall's own doc comment) push into this
  // array as they're invoked. It's plain Node-side state — the same process
  // running the test — so a spec reads it back directly, no page.evaluate
  // round trip needed.
  calls: RecordedCall[];
};

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use, testInfo) => {
    const repo = TempRepo.init(testInfo.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "repo");
    try {
      await use(repo);
    } finally {
      repo.dispose();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  calls: async ({}, use) => {
    await use([]);
  },
  page: async ({ page, repo, calls }, use) => {
    await installTauriMock(page, repo, calls);
    await use(page);
  },
});

export { expect };
