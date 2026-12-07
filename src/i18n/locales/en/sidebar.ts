// Sidebar (refs / branches / remotes / tags / submodules / snapshots) strings.
// Keys become `sidebar.<key>`.
export default {
  // Empty state + filter bar.
  no_repo_open: "No repository open",
  no_repo_sub: "Branches, remotes, and snapshots will show up here once you open one.",
  open_repo: "Open a repository…",
  filter_refs: "Filter refs…",
  auto_tip: "Auto: show the current branch plus anything with unpushed commits, and the most recently active unmerged branches, always up to date",
  auto: "Auto",
  show_all_branches: "Show all branches",
  hide_all_tip: "Hide every branch except the current one, then pick a few back in",
  hide_all_branches: "Hide all branches",
  // Section headings.
  local: "Local",
  remote: "Remote",
  tags: "Tags",
  submodules: "Submodules",
  snapshots: "Snapshots",
  // Fold-all buttons.
  expand_branch_folders: "Expand all branch folders",
  collapse_branch_folders: "Collapse all branch folders",
  expand_tag_folders: "Expand all tag folders",
  collapse_tag_folders: "Collapse all tag folders",
  // Branch rows.
  current_always_shown: "The current branch is always shown in the graph",
  toggle_branch_visible: "Show/hide this branch in the graph",
  copied: "Copied!",
  copy_branch_name: "Copy branch name",
  copy_branch_name_named: "Copy branch name {name}",
  branch_actions: "Branch actions",
  // Remote rows. Checking out is a remote row's only action, so its ⋮ button
  // opens the checkout confirm directly instead of a menu — hence a verb here
  // where a local branch's button just says "Branch actions".
  checkout_remote: "Checkout this remote branch",
  checkout_named: "Checkout {name}",
  // New branch form.
  branch_name_placeholder: "branch name…",
  branch_from: "Branch from",
  from_head: "from HEAD (current)",
  new_branch: "New branch…",
  // Remote section.
  manage_remotes: "Manage remotes…",
  manage_remotes_aria: "Manage remotes",
  // Tags section.
  tag_actions: "Tag actions",
  remote_actions: "Remote branch actions",
  remote_actions_named: "Actions for {name}",
  tag_name_placeholder: "tag name…",
  tag_message_placeholder: "message (optional — annotated tag)…",
  tag_target: "Tag target",
  at_head: "at HEAD (current)",
  new_tag: "New tag…",
  // Submodules section.
  no_submodules: "no submodules",
  recursive: "Recursive (nested submodules)",
  sync_all: "Sync all",
  update_all: "Update all",
  sub_removed_uncommitted: "removed (uncommitted) — commit via Workdir",
  sub_unreadable_cyclic: "unreadable — possible cyclic submodule reference",
  submodule_actions: "Submodule actions",
  submodule_url_placeholder: "repository URL…",
  submodule_path_placeholder: "path (e.g. vendor/lib)…",
  submodule_branch_placeholder: "branch (optional)…",
  add_submodule: "Add submodule…",
  not_cloned: "not cloned",
  sub_blocked_tip: "This submodule is {status} — resolve it before updating.",
  // Submodule status labels (status chip).
  sub_status_clean: "clean",
  sub_status_dirty: "dirty",
  sub_status_out_of_date: "out of date",
  sub_status_conflicted: "conflicted",
  sub_status_not_initialized: "not initialized",
  sub_status_removed: "removed",
  sub_status_unreadable: "unreadable",
  // Snapshots section.
  no_snapshots: "no snapshots yet",
  snapshot_label: "snapshot",
  preview_snapshot: "Preview this snapshot",
  no_message: "(no message)",
  copied_check: "copied ✓",
  snapshots_more: "+{n} more · newest shown first",
  // Branch actions menu.
  checkout: "Checkout",
  push: "Push",
  push_to: "Push to…",
  force_push_lease: "Force push (with lease)…",
  force_push_override: "Force push — override remote…",
  merge_into_current: "Merge into current…",
  compare_with_current: "Compare with current branch",
  peek_files: "Peek at files…",
  rebase_onto: "Rebase current branch onto here",
  interactive_rebase_onto: "Interactive rebase onto here…",
  reset_to_upstream: "Reset to {upstream}…",
  copy_name: "Copy name",
  rename: "Rename…",
  delete: "Delete…",
  // Push-to popover.
  push_to_head: "Push <b>{name}</b> to…",
  push_remote_aria: "Target remote",
  push_same_name: "{name} (same name)",
  enter_to_push: "Enter to push, Esc to cancel",
  push_submit: "Push",
  // Rename popover.
  rename_head: "Rename <b>{name}</b>",
  new_branch_name: "new branch name",
  enter_to_rename: "Enter to rename, Esc to cancel",
  // Merge menu.
  merge_auto: "Auto (fast-forward if possible)",
  merge_no_ff: "Always create a merge commit",
  merge_ff_only: "Fast-forward only",
  merge_squash: "Squash (no commit)",
  // Dirty-tree checkout chooser.
  file: "file",
  files_plural: "files",
  dirty_overwrite: "{n} {files} would be overwritten switching to <b>{name}</b>:",
  stash_switch_reapply: "Stash, switch, then reapply",
  stash_switch_leave: "Stash, switch, leave stashed",
  force_switch_discard: "Force switch, discarding my changes…",
  // Checkout confirm.
  switch_to_confirm: "Switch to <b>{name}</b>?",
  switch: "Switch",
  pull_into_current: "Pull into {branch} (fast-forward)",
  // Tag menu.
  push_to_origin: "Push to origin",
  // Submodule menu.
  open: "Open",
  sync: "Sync",
  init_update: "Init + update",
  update: "Update",
  deinit: "Deinit",
  remove: "Remove…",
  // ── Tama toasts (controller: sidebar.svelte.ts) ─────────────────────────
  // Branch-visibility persistence.
  couldnt_save_visibility: "Couldn't save which branches to show.",
  // Click-to-jump (jumpToRef). Four different situations all end in "there is
  // no row for that commit", and only ONE of them is a checkbox problem — so
  // each gets its own message rather than one vague catch-all. jump_not_shown
  // is the checkbox one; jump_not_reachable is the normal case for a tag, since
  // tags never seed the graph walk and have no checkbox to tick, so "tick its
  // checkbox" would be advice a user cannot follow.
  jump_no_commit: "{name} has no commit to jump to.",
  jump_still_loading: "Still loading the graph — try {name} again in a moment.",
  jump_not_shown: "{name} isn't shown in the graph — tick its checkbox to load it.",
  // The graph finished loading but stopped short (memory-capped, or the walk
  // hit an error partway). Says so plainly instead of blaming the ref: the
  // branch IS shown, so jump_not_reachable's "no branch currently shown reaches
  // its commit" would argue with itself here.
  jump_graph_incomplete: "Only part of the history is loaded — {name}'s commit may be older than what was loaded.",
  jump_not_reachable: "{name} isn't in the loaded graph — no branch currently shown reaches its commit.",
  // Submodule init / update / add / sync / deinit / remove.
  opened_demo: "Opened {path} (demo).",
  init_updated_demo: "Initialized + updated {path} (demo).",
  initializing: "Initializing {path}…",
  initialized: "Initialized {path}.",
  couldnt_initialize: "Couldn't initialize {path}.",
  init_failed: "Init failed — {error}",
  updated_demo: "Updated {path} (demo).",
  updating: "Updating {path}…",
  updated: "Updated {path}.",
  couldnt_update: "Couldn't update {path}.",
  update_failed: "Update failed — {error}",
  updated_all_demo: "Updated all submodules (demo).",
  updating_submodules: "Updating submodules…",
  submodules_updated: "Submodules updated.",
  couldnt_update_submodules: "Couldn't update submodules.",
  added_submodule_demo: "Added submodule {path} (demo).",
  adding_submodule: "Adding submodule {path}…",
  added_submodule: "Added submodule {path}.",
  couldnt_add_submodule: "Couldn't add submodule {path}.",
  add_failed: "Add failed — {error}",
  synced_demo: "Synced {path} (demo).",
  syncing: "Syncing {path}…",
  synced: "Synced {path}.",
  couldnt_sync: "Couldn't sync {path}.",
  sync_failed: "Sync failed — {error}",
  synced_all_demo: "Synced all submodules (demo).",
  syncing_submodules: "Syncing submodules…",
  submodules_synced: "Submodules synced.",
  couldnt_sync_submodules: "Couldn't sync submodules.",
  deinit_arm: "Deinitializing {path} — type the path to arm it. I back up its uncommitted changes first.",
  deinit_title: "Deinit submodule — {path}",
  deinit_desc:
    "This clears the submodule's own checked-out files and unregisters it locally. Its committed history is NOT deleted — it stays in .git/modules and can be restored instantly (no re-clone) with Init + update. Only its UNCOMMITTED changes are at risk.",
  deinit_lose:
    "<h5>What happens</h5><ul><li>Clears <code>{path}</code>'s working tree</li><li>Unregisters it from this repo's local config</li><li>Its own uncommitted changes are backed up first, under <code>gitgui/submodule-backup/&#8230;</code></li></ul>",
  deinit_note:
    "I back up {path}'s own uncommitted changes before clearing it — its committed history is untouched and restorable via Init + update. This is NOT the global Undo ({undoKey}) — that only ever rewinds THIS repo's own branches/HEAD.",
  deinit_confirm: "Deinit submodule",
  deinitialized_demo: "Deinitialized {path} (demo).",
  deinitializing: "Deinitializing {path}…",
  kept_deinit_cancelled: "Kept {path} — deinit cancelled.",
  deinitialized: "Deinitialized {path}.",
  couldnt_deinit: "Couldn't deinit {path}.",
  deinit_failed: "Deinit failed — {error}",
  remove_arm: "Removing {path} — type the path to arm it. I back up any uncommitted changes first.",
  remove_title: "Remove submodule — {path}",
  remove_desc:
    "This removes {path} from this repository entirely: its checked-out files, its .gitmodules entry, and its tracked reference. This is staged, not committed — you'll still need to commit it. Its committed history is NOT deleted (it stays in .git/modules), and any of its own uncommitted changes are backed up first.",
  remove_lose:
    "<h5>What happens</h5><ul><li>Clears and unregisters <code>{path}</code> (same as Deinit)</li><li>Stages its removal from the index (<code>git rm</code>)</li><li>Removes and stages its <code>[submodule]</code> entry from <code>.gitmodules</code></li><li>Nothing is committed — review and commit when ready</li></ul>",
  remove_note:
    "If {path} had uncommitted changes, they're backed up first. This only STAGES the removal — Undo/discard the staged .gitmodules + {path} changes the normal way if you change your mind before committing.",
  remove_confirm: "Remove submodule",
  removed_demo: "Removed {path} (demo).",
  removing: "Removing {path}…",
  removed: "Removed {path}.",
  couldnt_remove: "Couldn't remove {path}.",
  remove_failed: "Remove failed — {error}",
  // Checkout / switch.
  checked_out_demo: "Checked out {name} (demo).",
  checking_out: "Checking out {name}…",
  on_branch_now: "On {name} now. にゃ〜",
  couldnt_checkout_uncommitted: "Couldn't check out {name} — you may have uncommitted changes.",
  checkout_failed: "Checkout failed — {error}",
  checked_out_tracking_demo: "Checked out {name} tracking {remote} (demo).",
  creating_to_track: "Creating {name} to track {remote}…",
  on_branch_tracking_now: "On {name} now, tracking {remote}. にゃ〜",
  couldnt_checkout_remote: "Couldn't check out {remote}.",
  // Dirty-tree stash-then-switch modes.
  stash_reapply_demo: "Stashed, switched to, and reapplied onto {name} (demo).",
  stash_leave_demo: "Stashed and switched to {name} (demo).",
  stashing_changes: "Stashing your changes…",
  couldnt_stash: "Couldn't stash your changes — nothing was switched.",
  switching_to: "Switching to {name}…",
  couldnt_switch: "Couldn't switch to {name}.",
  changes_safely_stashed: " Your changes are safely stashed — see Manage Stash.",
  on_branch_stashed: "On {name} now — your changes are stashed. にゃ〜",
  reapplying_changes: "Reapplying your changes…",
  couldnt_reapply: "Couldn't reapply your stashed changes — they're kept in the stash list.",
  force_switch_arm: "Switching to {name} will DISCARD ALL your uncommitted changes, not just the {n} blocking this switch — type the branch name to arm it.",
  force_switch_files_one: "{n} file",
  force_switch_files_other: "{n} files",
  force_switch_title: "Force switch — discard changes — {name}",
  force_switch_desc:
    "This discards ALL of your uncommitted tracked changes — not just the {n} blocking this switch, but anywhere else in the working tree too — and switches to {name}, no matter what. Prefer Stash, switch, then reapply (or leave stashed) unless you're certain you don't need any of these changes.",
  force_switch_lose:
    "<h5>What happens</h5><ul><li>Permanently discards ALL of your uncommitted tracked/staged changes across the whole working tree — not just the {n} that blocked this switch</li><li>Switches to <code>{name}</code></li></ul>",
  force_switch_note:
    "This is NOT recoverable, and it is NOT limited to the {n} named above — every uncommitted tracked/staged change in the repository is gone the instant you confirm. Safety Manager/Undo only ever protects committed history, never uncommitted content.",
  force_switch_confirm: "Discard & switch",
  force_switched_demo: "Force-switched to {name} (demo).",
  force_switching: "Force-switching to {name}…",
  on_branch_now_plain: "On {name} now.",
  // New branch.
  created_from_demo: "Created {name} from {from} (demo).",
  created_demo: "Created {name} (demo).",
  creating: "Creating {name}…",
  branch_created: "Branch {name} created.",
  couldnt_create: "Couldn't create {name}.",
  create_failed: "Create failed — {error}",
  // Delete branch.
  delete_branch_arm: "Deleting {name} — type the branch name to arm it. I pin its tip first.",
  delete_branch_title: "Delete branch — {name}",
  delete_branch_desc: "This removes the local branch ref. Its tip is pinned to a backup first, so the commits stay recoverable by sha.",
  delete_branch_lose:
    "<h5>What happens</h5><ul><li>Removes local branch <code>{name}</code></li><li>Its tip is pinned under <code>refs/gitgui/deleted/…</code> — recover with ＋ New branch → the printed sha</li></ul>",
  delete_branch_note: "I pin the branch tip before deleting; {undoKey} restores your CURRENT branch position (not the deleted branch).",
  delete_branch_confirm: "Delete branch",
  delete_remote: "Delete on remote…",
  delete_remote_branch_arm: "Deleting remote branch {target} — type the branch name to arm it.",
  delete_remote_branch_title: "Delete remote branch — {target}",
  delete_remote_branch_desc: "This deletes the branch directly on the remote server (git push {remote} :refs/heads/{branch}).",
  delete_remote_branch_lose:
    "<h5>What happens</h5><ul><li>Permanently deletes branch <code>{branch}</code> on remote <code>{remote}</code></li><li>Removes the local remote-tracking ref <code>{target}</code></li><li>Your local branches (if any) are left untouched</li></ul>",
  delete_remote_branch_note: "Remote branch deletion cannot be undone with {undoKey}; push the branch again to restore it if you still have it locally.",
  delete_remote_type_noun: "remote branch",
  delete_remote_type_verb: "confirm deleting it on the remote",
  delete_remote_branch_confirm: "Delete remote branch",
  deleted_demo: "Deleted {name} (demo).",
  deleting: "Deleting {name}…",
  kept_delete_cancelled: "Kept {name} — delete cancelled.",
  deleted: "Deleted {name}.",
  couldnt_delete: "Couldn't delete {name}.",
  delete_failed: "Delete failed — {error}",
  // Reset to upstream.
  reset_arm: "Resetting {name} to {upstream} — type the branch name to arm it. I pin its tip first.",
  reset_title: "Reset {name} to {upstream}",
  reset_desc:
    "This hard-resets the branch to match its upstream — any local commits or uncommitted changes on it are discarded. Its tip is pinned to a backup first, so the commits stay recoverable.",
  // _head: {name} is the checked-out branch, so its working tree goes too.
  reset_lose_head:
    "<h5>What happens</h5><ul><li>Moves local branch <code>{name}</code> to match <code>{upstream}</code></li><li>Discards any local-only commits AND uncommitted working-tree changes on <code>{name}</code></li></ul>",
  reset_lose:
    "<h5>What happens</h5><ul><li>Moves local branch <code>{name}</code> to match <code>{upstream}</code></li><li>Discards any local-only commits on <code>{name}</code></li></ul>",
  reset_note_head: "I pin {name}'s current tip before resetting; {undoKey} restores it.",
  reset_note:
    "I pin {name}'s current tip before resetting; {undoKey} restores it (checking {name} back out first, since it may no longer be the current branch).",
  reset_confirm: "Reset branch",
  reset_demo: "Reset {name} to {upstream} (demo).",
  resetting: "Resetting {name} to {upstream}…",
  reset_done: "Reset {name} to {upstream}.",
  couldnt_reset: "Couldn't reset {name}.",
  reset_failed: "Reset failed — {error}",
  // Push branch.
  pushed_demo: "Pushed {target} (demo).",
  pushing: "Pushing {target}…",
  pushed: "Pushed {target}.",
  couldnt_push: "Couldn't push {target}.",
  push_failed: "Push failed — {error}",
  // Rename branch.
  renamed_demo: "Renamed {from} → {to} (demo).",
  renaming: "Renaming {from} → {to}…",
  renamed_to: "Renamed to {to}.",
  couldnt_rename: "Couldn't rename {from}.",
  rename_failed: "Rename failed — {error}",
  // New tag.
  created_tag_at_demo: "Created tag {name} at {target} (demo).",
  created_tag_demo: "Created tag {name} (demo).",
  creating_tag: "Creating tag {name}…",
  tag_created: "Tag {name} created.",
  couldnt_create_tag: "Couldn't create tag {name}.",
  // Delete tag.
  delete_tag_arm: "Deleting tag {name} — type the tag name to arm it. I pin its target first.",
  delete_tag_title: "Delete tag — {name}",
  delete_tag_desc: "This removes the tag ref. Its target is pinned to a backup first, so it stays recoverable.",
  delete_tag_lose:
    "<h5>What happens</h5><ul><li>Removes tag <code>{name}</code></li><li>Its target is pinned under <code>refs/gitgui/deleted-tag/…</code> — recover with <code>git tag {name} &lt;pinned ref&gt;</code></li></ul>",
  delete_tag_note:
    "I pin the tag's target before deleting; this is NOT restorable via the global Undo ({undoKey}) — that only rewinds branches, never tags.",
  delete_tag_confirm: "Delete tag",
  deleted_tag_demo: "Deleted tag {name} (demo).",
  deleting_tag: "Deleting tag {name}…",
  deleted_tag: "Deleted tag {name}.",
  couldnt_delete_tag: "Couldn't delete tag {name}.",
  // Push tag.
  pushed_tag_demo: "Pushed tag {name} (demo).",
  pushing_tag: "Pushing tag {name}…",
  pushed_tag: "Pushed tag {name}.",
  couldnt_push_tag: "Couldn't push tag {name}.",
  open_as_project: "Open as project",
};
