# Open a branch as a project (temp worktree) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Open as project" checks a branch out into a detached temp worktree and opens that folder in the user's editor; "Remove temp worktrees" cleans them up.

**Architecture:** New Rust module `peek_worktree.rs` (git CLI via the WSL-aware `safety::run_git_worktree`) with pure `*_inner` cores + thin Tauri commands. Editor = a new named-tool kind `Editor` in `tool_settings.rs`. Frontend: Branch Peek button, branch context menus, one ⌘K action.

**Tech Stack:** Rust (git CLI, tauri_plugin_opener), Svelte 5, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-07-peek-open-as-project-design.md`

## Global Constraints
- Branch `feat/peek-open-as-project` off `dev`; PR into `dev`.
- Worktrees are always `--detach`; never touch main HEAD/index/working tree/branch refs; no Safety Manager snapshot.
- Temp root: `std::env::temp_dir()/gitcat-peek/<repo-slug>-<hash>/<branch-slug>-<hash>-wt` (reuse `branch_peek::peek_dir`, make it `pub(crate)`).
- Never discard a dirty temp worktree without the user confirming.
- The webview never passes an absolute path to open: commands take `(path, branch)`.
- After adding/changing commands: `cd src-tauri && cargo test export_bindings` regenerates `src/ipc/bindings.ts` (commit it).
- i18n en/zh/ko for every new string.

## Review Focus
- Branch names with `/` and odd characters (`feature/x`, `fix#12`) → distinct temp dirs, no path traversal (slug+hash already does this; test `feature/x` vs `feature-x`).
- The OS temp cleaner deleted the worktree dir but `.git/worktrees/<name>` remains → next open prunes and succeeds instead of "already registered".
- Opening the CURRENT branch → still works (detached, so no "already checked out" error).
- Remote branch `origin/feature` → works (detached checkout of a remote ref).
- Repo path with spaces → editor command receives one argument (quote `{path}` substitution; test it).

---

### Task 1: Editor tool kind

**Files:**
- Modify: `src-tauri/src/tool_settings.rs` (`ToolKind`, `ToolSettings`, the on-disk file struct ~line 235, `load_from`/`save_to` mapping ~294/335, `active_named_tool`, `set_active_tool_in`, `kind_label`)
- Modify: `src/islands/externaltools/externaltools.svelte.ts` (+ its `.svelte` view: the kind picker and per-kind "active" selector) and `src/i18n/locales/{en,zh,ko}/externaltools.ts`
- Test: unit tests in `tool_settings.rs`; `src-tauri/tests/tool_settings.rs`; `src/islands/externaltools/*.test.ts`

**Interfaces:**
- Produces (Rust): `ToolKind::Editor`; `ToolSettings.active_editor_tool_id: Option<String>`; `pub fn resolve_editor_command(settings: &ToolSettings) -> Option<String>` (active Editor tool's cmd, blank → None); `pub fn build_editor_command(cmd: &str, dir: &Path) -> String` (replaces every `{path}` with the shell-quoted dir; if `cmd` has no `{path}`, appends ` <quoted dir>`).
- Produces (TS): `ToolKind` now includes `"editor"`; `activeIdFor("editor")`.

- [ ] **Step 1: Failing Rust tests:** `resolve_editor_command_uses_active_editor_tool` (upsert `NamedTool{id:"code",kind:Editor,cmd:"code {path}"}`, set active → `Some("code {path}")`; no active → `None`); `build_editor_command_quotes_path_with_spaces` (`"code {path}"`, `/tmp/a b` → `code '/tmp/a b'` on unix; Windows quoting `"C:\a b"` under `cfg(windows)`); `build_editor_command_appends_when_no_placeholder` (`"zed"` → `zed '/tmp/x'`); `settings_roundtrip_keeps_active_editor` (save_to/load_from preserves `active_editor_tool_id`); a v1/old file without the field loads with `None`.
- [ ] **Step 2:** `cd src-tauri && cargo test tool_settings` → FAIL.
- [ ] **Step 3:** Implement. Shell-quote with the same rule the commit command path uses (`sh -c` on unix: single-quote, escape `'` as `'\''`; `cmd /C` on Windows: double-quote).
- [ ] **Step 4:** Frontend: add `"editor"` to the kind picker (label en "Editor", placeholder `code {path}`), `activeIdFor`/`applyActive` branches, and a test in the externaltools test file that `activeIdFor("editor")` reflects `activeEditorToolId` from loaded settings. `cargo test export_bindings`, then `pnpm test` + `cargo test` → PASS.
- [ ] **Step 5: Commit** `feat(tools): an Editor kind of named tool ({path} placeholder)`.

### Task 2: Temp worktree core

**Files:**
- Create: `src-tauri/src/peek_worktree.rs` (+ `pub mod peek_worktree;` in `lib.rs`)
- Modify: `src-tauri/src/branch_peek.rs` (`peek_dir` → `pub(crate)`)
- Test: `src-tauri/tests/peek_worktree.rs` (pattern: `tests/branch_peek.rs`, `common::TempRepo`)

**Interfaces:**
- Produces:
  - `pub struct PeekWorktree { pub path: String, pub stale: bool }` (specta, camelCase). `stale` = existed with local edits, left as-is.
  - `pub struct PeekWorktreeInfo { pub path: String, pub dirty: bool }`.
  - `pub fn open_branch_worktree_inner(repo: &str, branch: &str) -> Result<PeekWorktree, String>`
  - `pub fn list_peek_worktrees_inner(repo: &str) -> Result<Vec<PeekWorktreeInfo>, String>` — registered worktrees (`git worktree list --porcelain`) whose path is under this repo's `gitcat-peek/<repo-slug-hash>/` dir (compare canonicalized paths; macOS `/var` vs `/private/var`).
  - `pub fn remove_peek_worktrees_inner(repo: &str) -> Result<usize, String>`

Algorithm for open: `validate_revision(branch)` → `dir = peek_dir(repo, branch) + "-wt"` → `git worktree prune` → if `dir` is a registered worktree: dirty (`git -C dir status --porcelain` non-empty) ⇒ `stale: true`, else `git -C dir checkout -q --detach <branch>` ⇒ `stale: false`; else (if `dir` exists but is not registered, remove it first) `git worktree add -q --detach <dir> <branch>`. All writes via `safety::run_git_worktree`. Errors use `ierrp` with new `err_repo.peek_worktree_failed` (`{detail}`).

- [ ] **Step 1: Failing integration tests** (`--no-gpg-sign` fixtures as in other suites):
  - `opens_branch_files_in_a_detached_worktree_without_touching_main` — repo from `branch_peek.rs`'s `peek_repo` shape; after open: `dir/docs/new.md` exists; main `rev-parse HEAD`, `status --porcelain`, `symbolic-ref HEAD` unchanged; `git checkout feature` in main still succeeds.
  - `reopening_a_clean_worktree_moves_it_to_the_new_tip` — commit on feature, reopen → `git -C dir rev-parse HEAD` == feature tip, `stale == false`.
  - `reopening_a_dirty_worktree_leaves_it_alone` — write a file in dir, add a commit to feature, reopen → `stale == true`, HEAD unchanged, file still there.
  - `current_branch_and_remote_branch_both_open` — open `main` while main is checked out; clone fixture + open `origin/feature`.
  - `slashy_names_get_distinct_dirs` — `feature/x` and `feature-x` → different paths.
  - `prunes_a_worktree_whose_dir_was_deleted` — open, `rm -rf dir`, open again → Ok.
  - `list_and_remove_only_touch_gitcat_peek_worktrees` — also add an unrelated user worktree elsewhere; list returns only the peek one with correct `dirty`; remove returns 1; user worktree still listed by `git worktree list`.
- [ ] **Step 2:** `cd src-tauri && cargo test --test peek_worktree` → FAIL (module missing).
- [ ] **Step 3:** Implement `peek_worktree.rs` per the algorithm above; i18n the new error key in `src/i18n/locales/{en,zh,ko}/err_repo.ts`.
- [ ] **Step 4:** Run the suite → PASS; `cargo clippy --all-targets` clean.
- [ ] **Step 5: Commit** `feat(peek): check a branch out into a detached temp worktree`.

### Task 3: Tauri commands + editor launch

**Files:**
- Modify: `src-tauri/src/peek_worktree.rs`, `src-tauri/src/lib.rs` (register commands), `src/ipc/bindings.ts` (regenerated)
- Test: unit tests in `peek_worktree.rs`

**Interfaces:**
- Consumes: Task 1 `resolve_editor_command`, `build_editor_command`; Task 2 cores; `tool_settings` loader for the app config path.
- Produces commands (all `run_blocking`):
  - `open_branch_as_project(app, path, branch) -> Result<OpenedProject, String>` where `OpenedProject { path: String, stale: bool, opened_with: OpenedWith }`, `enum OpenedWith { Editor, Code, System }` (specta string enum: `"editor" | "code" | "system"`).
  - `list_peek_worktrees(path) -> Result<Vec<PeekWorktreeInfo>, String>`
  - `remove_peek_worktrees(path) -> Result<usize, String>`
- Launch chain (pure decision fn so it's testable): `pub fn pick_launcher(configured: Option<String>, code_on_path: bool) -> Launcher` with `Launcher::{Shell(String), Code, System}`. `Shell(cmd)` runs `build_editor_command(cmd, dir)` via `sh -c` / `cmd /C`, spawned detached (don't wait); `Code` spawns `code <dir>`; `System` uses `app.opener().open_path(dir)`. `code_on_path`: search `PATH` entries for `code` (`code.cmd` on Windows) — the login-shell PATH is already adopted at startup (`shell_env::adopt_login_shell_path`).

- [ ] **Step 1: Failing tests:** `pick_launcher_prefers_configured_then_code_then_system` (three cases).
- [ ] **Step 2:** `cargo test peek_worktree` → FAIL.
- [ ] **Step 3:** Implement + register the three commands; `cargo test export_bindings`.
- [ ] **Step 4:** `cargo test` + `pnpm check` → PASS.
- [ ] **Step 5: Commit** `feat(peek): open_branch_as_project / list / remove commands`.

### Task 4: UI — Branch Peek, context menus, ⌘K, docs

**Files:**
- Modify: `src/islands/branchpeek/branchpeek.svelte.ts`, `BranchPeek.svelte` (header, next to Open externally ~line 129)
- Modify: `src/islands/sidebar/Sidebar.svelte` (local branch menu near `peek_files` ~line 946 — shown for ALL local branches incl. current; remote menu ~line 1120, skip `*/HEAD`), `sidebar.svelte.ts` if a helper is cleaner
- Modify: `src/islands/cmdk/cmdk.svelte.ts` (action `"remove-temp-worktrees"`, repo-scoped)
- Modify: i18n `branchpeek.ts`, `sidebar.ts`, `cmdk.ts` (en/zh/ko); `docs/guide/branches.md` (Peeking section: Open as project + cleanup)
- Test: `src/islands/branchpeek/branchpeek.svelte.test.ts`, `src/islands/cmdk/cmdk.svelte.test.ts`, `e2e/branch-peek.spec.ts`

**Interfaces:**
- Consumes: `commands.openBranchAsProject(repo, branch)`, `commands.listPeekWorktrees(repo)`, `commands.removePeekWorktrees(repo)`; `bridge.armDanger` (shape: see `sidebar.svelte.ts` `deleteRemoteBranch`).
- Produces: `branchPeekCtrl.projectBusy: boolean`, `branchPeekCtrl.openAsProject(branch?: string): Promise<void>` (defaults to `this.source`; callable without the modal open, so the context menu can use it), `cleanupPeekWorktrees(repo: string): Promise<void>` exported from branchpeek.svelte.ts.

Behaviour: Tama "thinking" while busy; on ok → `opened_with` decides the toast: editor/code → "Opened {branch} as a project"; system → "Opened the folder. Set an Editor in External Tools to open it in your editor"; `stale` → "Opened your existing copy — it has local edits, so it was not updated". Cleanup: list → none ⇒ "No temp worktrees"; any dirty ⇒ `armDanger` (phrase = repo folder name) then remove; all clean ⇒ remove directly; toast count. A result from a superseded call is dropped (same seq-guard pattern as `openExternal`). Design mode (`!IN_TAURI`): demo toast, no command.

- [ ] **Step 1: Failing vitest tests:** `openAsProject` calls `openBranchAsProject(repo, source)` once and ignores a second click while busy; `stale` result shows the stale message; `system` shows the set-an-editor message; cleanup with a dirty entry calls `armDanger` and NOT `removePeekWorktrees` until confirmed; cleanup with clean entries removes directly; cmdk lists `remove-temp-worktrees` for query "worktree".
- [ ] **Step 2:** `pnpm vitest run src/islands/branchpeek src/islands/cmdk` → FAIL.
- [ ] **Step 3:** Implement controller, button, menu items, ⌘K action, i18n, docs.
- [ ] **Step 4:** e2e in `branch-peek.spec.ts`: design mode shows an "Open as project" button and clicking it shows the demo toast. Run `pnpm test`, `pnpm check`, `pnpm test:e2e e2e/branch-peek.spec.ts` → PASS.
- [ ] **Step 5:** Manual check with the `run` skill: `pnpm tauri dev`, open a real repo, right-click a branch → Open as project → editor (or Finder) opens the temp folder; ⌘K Remove temp worktrees → count toast; `git worktree list` clean.
- [ ] **Step 6: Commit** `feat(peek): Open as project from Branch Peek, branch menus and ⌘K cleanup`.
