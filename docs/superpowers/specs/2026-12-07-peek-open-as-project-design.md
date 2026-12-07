# Branch Peek: open the branch as a project (temp worktree) — design

## Intent
Branch Peek's **Open externally** copies ONE file of another branch to a temp
folder and opens it with the default app. The user wants to open the WHOLE
branch as a project in their editor — browse it, search it, run it — without
checking it out in the main working tree.

## Goals
- From Branch Peek (and the branch right-click menu), **Open as project**:
  check the branch out into a temp linked worktree and open that folder in the
  user's editor.
- Works for local and remote branches.
- The main working tree, index, HEAD and the branch itself are never touched.
- A way to remove these temp worktrees.

## Non-goals
- Not a general worktree manager (list/create/switch arbitrary worktrees).
- Not opening the temp worktree as a GitCat repo tab.

## Anti-goals
- Locking the branch: a temp worktree must never stop the user from checking
  that branch out in the main tree. Hence `--detach`.
- Silently throwing away edits the user made inside a temp worktree.

## Approaches (user picked A)
- **A — `git worktree add --detach <tmp> <branch>`.** Real checkout; the
  editor's git features work. Cost: git records the worktree in
  `.git/worktrees/`, so GitCat must clean up.
- B — export the tree into a plain temp folder (no `.git`). No cleanup, but
  the editor sees no git. Rejected.

## Design
**Backend (new commands in `branch_peek.rs`, or a small `peek_worktree.rs`):**
- `open_branch_as_project(path, branch)`:
  1. `validate_revision(branch)`.
  2. Target dir: `temp_dir()/gitcat-peek/<repo-slug-hash>/<branch-slug-hash>-wt`
     (reuse `peek_dir`'s naming, sibling to the single-file copies).
  3. If that dir is not a registered worktree: `git worktree prune` then
     `git worktree add --detach <dir> <branch>`.
     If it is one already: if clean (`git status --porcelain` empty) →
     `git checkout --detach <branch>` inside it to move to the current tip;
     if dirty → leave it as-is and return `stale: true` so the UI can say
     "opened your existing copy; it has local edits, not updated".
  4. Open the folder with the editor (below). Return `{ path, stale }`.
  - Writes go through the WSL-aware worktree git path (`run_git_worktree` /
    `git_command_env`), same as other working-tree writes.
  - Runs off the main thread (`run_blocking`); worktree add on a big repo can
    take seconds, so the button shows busy state.
  - No Safety Manager snapshot: no ref/index/HEAD of the main repo changes.
- `remove_peek_worktrees(path)`: for every registered worktree whose path is
  under this repo's `gitcat-peek` dir: `git worktree remove --force`, then
  `git worktree prune`. Returns the count. Confirm in the UI first if any are
  dirty (it discards their edits).
- `git worktree prune` also runs before step 3, so worktrees whose temp dirs
  the OS cleaned up don't block a new add.

**Editor:**
- New tool kind `Editor` in `tool_settings.rs` named tools (`ToolKind::Editor`),
  cmd with a `{path}` placeholder (e.g. `code {path}`, `zed {path}`,
  `idea {path}`), configured where the other named tools are.
- No editor configured → try `code` on the login-shell PATH (`shell_env`);
  not found → open the folder with the OS default (`opener.open_path`, Finder
  on macOS) and say so in a toast with a pointer to set an editor.

**Frontend:**
- Branch Peek header: **Open as project** button next to the per-file
  **Open externally**.
- Branch context menu (local + remote): **Open as project…**.
- ⌘K: **Remove temp worktrees** for the current repo.
- i18n en/zh/ko; docs/guide/branches.md updated.

## Left to the builder
- Exact module split, toast copy, busy-state UI.
- Whether named-tools UI needs anything beyond accepting the new kind.

## Tests
- Rust integration: add → folder has the branch's files, main HEAD/index/
  status unchanged, branch still checkoutable in main tree; second open on a
  clean worktree moves to the new tip; dirty worktree is left alone
  (`stale: true`); remove deletes and prunes; prune recovers after the temp
  dir is deleted out from under git.
- Unit: editor cmd `{path}` substitution + fallback chain.
- e2e (design mode): button present, calls the command.
