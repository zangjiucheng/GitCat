// ⌘K command palette — controller (Svelte 5 runes singleton).
//
// Fuzzy-searches commits + refs already loaded into the canvas's own graph
// state (`bridge.G`/`bridge.BACKEND`) — there is no dedicated backend command,
// this is pure frontend logic over data `load_graph`/`list_refs` already
// fetched elsewhere. Jumping to a result reaches directly into the canvas's
// scroll/select state through the bridge, the same "island pokes the shared
// canvas state" shape bisect/resolver already use.
//
// ACTIONS below are a second, much smaller result kind: the 4 tools that used
// to live in a permanent bottom drawer (Bisect/Reflog/Rerere/Plumbing — see
// index.html's own doc comment on the removed DRAWER section) and are now
// also reachable from here, same peer-island-import precedent
// bisectdrawer.svelte.ts already established (see that file's own doc
// comment) rather than routing through legacy/bridge.ts.

import * as bridge from "../../legacy/bridge";
import { reflogCtrl } from "../reflog/reflog.svelte.ts";
import { vimnavCtrl } from "../vimnav/vimnav.svelte.ts";
import { rerereCtrl } from "../rerere/rerere.svelte.ts";
import { plumbing } from "../plumbing/plumbing.svelte.ts";
import { repoSummaryCtrl } from "../reposummary/reposummary.svelte.ts";
import { remotesCtrl } from "../remotes/remotes.svelte.ts";
import { pullFromCtrl } from "../pullfrom/pullfrom.svelte.ts";
import { pushToCtrl } from "../pushto/pushto.svelte.ts";
import { resolver } from "../resolver/resolver.svelte.ts";
import { forcePushCtrl } from "../forcepush/forcepush.svelte.ts";
import { resetHeadCtrl } from "../resethead/resethead.svelte.ts";
import { localRef, sidebarCtrl } from "../sidebar/sidebar.svelte.ts";
import { exportPatchesCtrl } from "../exportpatches/exportpatches.svelte.ts";
import { applyPatchCtrl } from "../applypatch/applypatch.svelte.ts";
import { terminalCtrl } from "../terminal/terminal.svelte.ts";
import { pickaxeSearchCtrl } from "../pickaxesearch/pickaxesearch.svelte.ts";
import { codeSearchCtrl } from "../codesearch/codesearch.svelte.ts";
import { openBisectEntry } from "../bisectdrawer/bisectdrawer.svelte.ts";
import { dashboardCtrl, repoBasename } from "../dashboard/dashboard.svelte.ts";
import { repoTabsCtrl } from "../repotabs/repotabs.svelte.ts";
import { projectSwitcherCtrl } from "../projectswitcher/projectswitcher.svelte.ts";
import { externalToolsCtrl } from "../externaltools/externaltools.svelte.ts";
import { pluginsCtrl } from "../plugins/plugins.svelte.ts";
import { settingsCtrl } from "../settings/settings.svelte.ts";
import { cleanupPeekWorktrees } from "../branchpeek/branchpeek.svelte.ts";
import { danglingRecoveryCtrl } from "../danglingrecovery/danglingrecovery.svelte.ts";
import { repoFilesCtrl } from "../repofiles/repofiles.svelte.ts";
import { filterRepoCtrl } from "../filterrepo/filterrepo.svelte.ts";
import { keymap } from "@/keymap/registry.ts";
import type { ScopeHandle } from "@/keymap/scopes.ts";
import { ACCELERATORS } from "@/keymap/accelerators.ts";
import { formatSpec, shortcutLabel } from "@/keymap/label.ts";
import { multimergeCtrl } from "../multimerge/multimerge.svelte.ts";
import { aboutCtrl } from "../about/about.svelte.ts";
import { updaterCtrl } from "../updater/updater.svelte.ts";
import { pluginCommandsCtrl } from "../plugincommands/plugincommands.svelte.ts";
import { pluginPanelsCtrl } from "../pluginpanels/pluginpanels.svelte.ts";
import { IN_TAURI } from "../../ipc/env";
import { t, be } from "@/i18n/i18n.svelte.ts";
import { commands } from "../../ipc/bindings";

export const CMD_CAP = 50;
const CMD_BUF = 250;
// With no query the actions are a fixed menu that can by itself reach CMD_CAP
// (plugin commands add to it), so recent commits get a floor of their own
// instead of whatever room the menu leaves.
export const RECENT_MIN = 10;
const REF_DEFAULT = 12;

// `oid` = a commit folded away in focus mode (no row of its own): picking it
// goes through bridge.goToOid, which expands the fold and selects the commit.
type CmdItem = { type: "commit"; row: number; subject: string; sha: string; author: string; hay: string; oid?: string };
// `hidden` = a branch/remote that EXISTS but isn't currently loaded into the
// graph (unchecked in the sidebar's branch-visibility). It has no row; picking it
// makes it visible instead of jumping (see jump()).
type RefItem = { type: "ref"; name: string; kind: string; row: number; sha: string; hidden?: boolean };
// Exported so the plugin-commands controller can build entries of this exact
// shape (plugincommands.svelte.ts imports it type-only, to avoid a runtime
// import cycle with this module).
export type ActionItem = {
  type: "action";
  id: string;
  label: string;
  hint: string;
  shortcut?: string;
  badge?: "branch" | "remote";
  keepOpen?: boolean;
  run: () => void;
};
export type CmdkResult = CmdItem | RefItem | ActionItem;

// Backs the macOS-only "Install 'gitcat' command in PATH" action below. Writes
// a `code`-style launcher via the Rust command and reports the outcome as a
// Tama toast (the same say/warn pair the setup wizard and sidebar already use).
async function installGitcatCommand(): Promise<void> {
  try {
    const res = await commands.installCliShim();
    if (res.status === "ok") {
      bridge.tama.say(t("cmdk.install_cli_ok", { path: res.data }), 6000);
    } else {
      bridge.tama.warn(be(res.error) || t("cmdk.install_cli_err"), 6000);
    }
  } catch (e) {
    bridge.tama.warn(t("cmdk.install_cli_err_e", { e: String(e) }), 6000);
  }
}

// Small and fixed — every entry always shown when the query is empty, or
// matched by label+hint the same way refs/commits are matched by their own
// text (see matchToks below). Built as a FUNCTION (not a module-level const)
// so each label/hint is translated with the CURRENT locale on every rebuild —
// filter() calls this, so a language switch is reflected the next time the
// palette filters (i.e. the next open / keystroke).
function buildActions(withSwitcher: boolean): ActionItem[] {
  // The open-repository switcher is search-only (#264 review): it is absent
  // from the empty-query menu on purpose. Every action pushed here consumes
  // the CMD_CAP budget before commits are appended, so listing, say, seven
  // open tabs with no query silently pushed every recent commit out of the
  // palette. The tab bar already shows those tabs; this list exists to reach
  // one by typing its name.
  //
  // `repoTabsCtrl.tabs` is reactive state, but buildActions() runs inside
  // filter() on every open/keystroke, so this list is always current without
  // subscribing the palette to it.
  const openKeys = new Set(repoTabsCtrl.tabs.map((tab) => tab.path.replace(/[/\\]+$/, "")));
  const tabActions: ActionItem[] = !withSwitcher
    ? []
    : [
        {
          type: "action",
          id: "switcher:dashboard",
          label: t("cmdk.switch_dashboard"),
          hint: t("cmdk.switch_dashboard_h"),
          shortcut: shortcutLabel("repoDashboard"),
          run: () => repoTabsCtrl.selectDashboard(),
        },
        ...repoTabsCtrl.tabs.map((tab, idx) => ({
          type: "action" as const,
          id: `switcher:${tab.path}`,
          label: t("cmdk.switch_tab", { name: repoBasename(tab.path) }),
          hint: tab.path,
          ...(idx < 9 ? { shortcut: formatSpec(`Mod+Alt+Digit${idx + 1}`) } : {}),
          run: () => void repoTabsCtrl.selectTab(tab.path),
        })),
        ...projectSwitcherCtrl.trackedRepos
          .filter((r) => !openKeys.has(r.path.replace(/[/\\]+$/, "")))
          .map((r) => ({
            type: "action" as const,
            id: `switcher:repo:${r.path}`,
            label: t("cmdk.open_repo_tab", { name: repoBasename(r.path) }),
            hint: r.path,
            run: () => void repoTabsCtrl.selectTab(r.path),
          })),
      ];
  return [
  ...tabActions,
  {
    type: "action",
    id: "switch-project",
    label: t("cmdk.switch_project"),
    hint: t("cmdk.switch_project_h"),
    shortcut: shortcutLabel("repoSwitch"),
    run: () => projectSwitcherCtrl.show(),
  },
  {
    type: "action",
    id: "checkout-branch",
    label: t("cmdk.checkout_branch"),
    hint: t("cmdk.checkout_branch_h"),
    keepOpen: true,
    run: () => cmdkCtrl.filter("checkout "),
  },
  { type: "action", id: "bisect", label: t("cmdk.bisect"), hint: t("cmdk.bisect_h"), run: () => openBisectEntry() },
  {
    type: "action",
    id: "reflog",
    label: t("cmdk.reflog"),
    hint: t("cmdk.reflog_h"),
    run: () => reflogCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "rerere",
    label: t("cmdk.rerere"),
    hint: t("cmdk.rerere_h"),
    run: () => rerereCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  { type: "action", id: "plumbing", label: t("cmdk.plumbing"), hint: t("cmdk.plumbing_h"), run: () => plumbing.show() },
  {
    type: "action",
    id: "repo-summary",
    label: t("cmdk.repo_summary"),
    hint: t("cmdk.repo_summary_h"),
    run: () => repoSummaryCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "uncommitted-changes",
    label: t("cmdk.uncommitted"),
    hint: t("cmdk.uncommitted_h"),
    shortcut: shortcutLabel("uncommitted"),
    run: () => bridge.goToUncommitted(),
  },
  {
    type: "action",
    id: "goto-head",
    label: t("cmdk.goto_head"),
    hint: t("cmdk.goto_head_h"),
    shortcut: shortcutLabel("head"),
    run: () => bridge.goToHead(),
  },
  {
    type: "action",
    id: "focus-mode",
    label: t("cmdk.focus_mode"),
    hint: t("cmdk.focus_mode_h"),
    shortcut: shortcutLabel("focusMode"),
    run: () => bridge.toggleFocusMode(),
  },
  // Each side panel on its own (#136); focus-mode above moves both at once.
  {
    type: "action",
    id: "toggle-sidebar",
    label: t("cmdk.toggle_sidebar"),
    hint: t("cmdk.toggle_sidebar_h"),
    run: () => bridge.toggleSidebar(),
  },
  {
    type: "action",
    id: "toggle-detail",
    label: t("cmdk.toggle_detail"),
    hint: t("cmdk.toggle_detail_h"),
    run: () => bridge.toggleDetailPanel(),
  },
  {
    type: "action",
    id: "shortcuts",
    label: t("cmdk.shortcuts"),
    hint: t("cmdk.shortcuts_h"),
    shortcut: "?",
    run: () => vimnavCtrl.openHelp(),
  },
  {
    type: "action",
    id: "help",
    label: t("cmdk.help"),
    hint: t("cmdk.help_h"),
    run: () => bridge.openHelpPage(),
  },
  {
    type: "action",
    id: "remotes",
    label: t("cmdk.remotes"),
    hint: t("cmdk.remotes_h"),
    run: () => remotesCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "export-patches",
    label: t("cmdk.export_patches"),
    hint: t("cmdk.export_patches_h"),
    run: () => exportPatchesCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "apply-patch",
    label: t("cmdk.apply_patch"),
    hint: t("cmdk.apply_patch_h"),
    run: () => applyPatchCtrl.applyPatch(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "pickaxe-search",
    label: t("cmdk.pickaxe"),
    hint: t("cmdk.pickaxe_h"),
    shortcut: shortcutLabel("pickaxe"),
    run: () => pickaxeSearchCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "author-search",
    label: t("cmdk.author_search"),
    hint: t("cmdk.author_search_h"),
    run: () => pickaxeSearchCtrl.showAuthor(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "code-search",
    label: t("cmdk.code_search"),
    hint: t("cmdk.code_search_h"),
    shortcut: shortcutLabel("codeSearch"),
    run: () => codeSearchCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  // Multi-repository dashboard (backlog #11): the ONE action here that does
  // NOT read/forward bridge.CUR_REPO at all — unlike every other entry above,
  // it's reachable whether or not a repo is currently open (see
  // dashboard.svelte.ts's own header doc).
  {
    type: "action",
    id: "repositories",
    label: t("cmdk.repositories"),
    hint: t("cmdk.repositories_h"),
    run: () => dashboardCtrl.show(),
  },
  // Pluggable external diff/merge tools (backlog #12): like Repositories just
  // above, this is a repo-independent settings modal — no `bridge.CUR_REPO`
  // forwarded (see externaltools.svelte.ts's own header doc).
  {
    type: "action",
    id: "external-tools",
    label: t("cmdk.external_tools"),
    hint: t("cmdk.external_tools_h"),
    run: () => externalToolsCtrl.show(),
  },
  // Peek worktree cleanup: lists on demand only (never on repo open).
  {
    type: "action",
    id: "remove-temp-worktrees",
    label: t("cmdk.remove_temp_worktrees"),
    hint: t("cmdk.remove_temp_worktrees_h"),
    run: () => void cleanupPeekWorktrees(bridge.CUR_REPO as unknown as string),
  },
  // Plugins manager — app-level like External Tools (no repo needed), its own
  // VS Code Extensions-style view (see plugins.svelte.ts).
  {
    type: "action",
    id: "plugins",
    label: t("cmdk.plugins"),
    hint: t("cmdk.plugins_h"),
    run: () => pluginsCtrl.show(),
  },
  // App Settings: theme/cherry-pick-default/auto-update-check prefs plus a
  // Git Identity section — repo-scoped like Reflog/Rerere (forwards
  // bridge.CUR_REPO) since that identity section needs to know which repo,
  // even though the modal itself is reachable with no repo open too.
  {
    type: "action",
    id: "settings",
    label: t("cmdk.settings"),
    hint: t("cmdk.settings_h"),
    shortcut: formatSpec(ACCELERATORS["settings"]),
    run: () => settingsCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  // The LLM Resolver's provider/model/key live on Settings → AI. The generic
  // Settings entry above never mentions AI, so searching "ai"/"llm" found
  // nothing — this entry is the findable route. setActiveTab must come AFTER
  // show(), which resets the tab to "general" on every open.
  {
    type: "action",
    id: "ai-settings",
    label: t("cmdk.ai_settings"),
    hint: t("cmdk.ai_settings_h"),
    run: () => {
      settingsCtrl.show(bridge.CUR_REPO as unknown as string);
      settingsCtrl.setActiveTab("ai");
    },
  },
  // fsck-based dangling-object recovery (backlog #13): repo-scoped like
  // Reflog/Rerere above (forwards bridge.CUR_REPO), NOT repo-independent like
  // Repositories/External Tools.
  {
    type: "action",
    id: "dangling-recovery",
    label: t("cmdk.dangling"),
    hint: t("cmdk.dangling_h"),
    run: () => danglingRecoveryCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  // .gitignore / .mailmap in-app editors (backlog #14, the FINAL backlog
  // item): repo-scoped like Reflog/Rerere/Dangling Commits above, NOT
  // repo-independent like Repositories/External Tools.
  {
    type: "action",
    id: "repo-files",
    label: t("cmdk.repo_files"),
    hint: t("cmdk.repo_files_h"),
    run: () => repoFilesCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  // Multi-branch merge (octopus or sequential — see multimerge.svelte.ts's
  // own header doc): repo-global like Pickaxe/Dangling Commits above (not
  // tied to any one branch's own context menu), so it lives here rather than
  // a per-branch-row menu item.
  {
    type: "action",
    id: "multi-merge",
    label: t("cmdk.multi_merge"),
    hint: t("cmdk.multi_merge_h"),
    run: () => multimergeCtrl.show(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "pull-from",
    label: t("cmdk.pull_from"),
    hint: t("cmdk.pull_from_h"),
    run: () => pullFromCtrl.show(),
  },
  {
    type: "action",
    id: "push-to",
    label: t("cmdk.push_to"),
    hint: t("cmdk.push_to_h"),
    run: () => pushToCtrl.show(),
  },
  {
    type: "action",
    id: "pull-merge",
    label: t("cmdk.pull_merge"),
    hint: t("cmdk.pull_merge_h"),
    run: () => resolver.pullMerge(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "pull-rebase",
    label: t("cmdk.pull_rebase"),
    hint: t("cmdk.pull_rebase_h"),
    run: () => resolver.pullRebase(bridge.CUR_REPO as unknown as string),
  },
  // The rest of the menu bar's repo actions (#140). Each runs exactly what
  // src/main.ts's "menu-action" case for the same id runs, so the palette,
  // the menu and the accelerator can never disagree. pull-ff is the plain
  // toolbar Pull — the one ⌘⇧L owns — next to the merge/rebase variants.
  {
    type: "action",
    id: "pull-ff",
    label: t("cmdk.pull_ff"),
    hint: t("cmdk.pull_ff_h"),
    shortcut: shortcutLabel("pull"),
    run: () => bridge.doPull(),
  },
  {
    type: "action",
    id: "fetch",
    label: t("cmdk.fetch"),
    hint: t("cmdk.fetch_h"),
    shortcut: shortcutLabel("fetch"),
    run: () => bridge.doFetch(),
  },
  {
    type: "action",
    id: "push",
    label: t("cmdk.push"),
    hint: t("cmdk.push_h"),
    shortcut: shortcutLabel("push"),
    run: () => bridge.doPush(),
  },
  {
    type: "action",
    id: "new-branch",
    label: t("cmdk.new_branch"),
    hint: t("cmdk.new_branch_h"),
    shortcut: formatSpec(ACCELERATORS["new-branch"]),
    run: () => sidebarCtrl.startNewBranch(),
  },
  // Pinned branches + Focus (the sidebar's Pinned section). Labels follow the
  // current state, so each reads as what picking it will do. Pin on a detached
  // HEAD has no branch to name: it stays listed and says so rather than
  // vanishing from search.
  {
    type: "action",
    id: "pin-current-branch",
    label: t(sidebarCtrl.head && sidebarCtrl.isPinned(localRef(sidebarCtrl.head)) ? "cmdk.unpin_current_branch" : "cmdk.pin_current_branch"),
    hint: t("cmdk.pin_current_branch_h"),
    run: () => {
      const head = sidebarCtrl.head;
      if (head) void sidebarCtrl.togglePin(localRef(head));
      else bridge.tama.warn(t("cmdk.no_current_branch"));
    },
  },
  {
    type: "action",
    id: "focus-pinned",
    label: t(sidebarCtrl.focusPinned ? "cmdk.unfocus_pinned" : "cmdk.focus_pinned"),
    hint: t(sidebarCtrl.focusPinned ? "cmdk.unfocus_pinned_h" : "cmdk.focus_pinned_h"),
    run: () => void sidebarCtrl.setFocus(!sidebarCtrl.focusPinned),
  },
  {
    type: "action",
    id: "collapse-folds",
    label: t("cmdk.collapse_folds"),
    hint: t("cmdk.collapse_folds_h"),
    run: () => sidebarCtrl.collapseFolds(),
  },
  {
    type: "action",
    id: "refresh",
    label: t("cmdk.refresh"),
    hint: t("cmdk.refresh_h"),
    run: () => document.getElementById("refreshBtn")?.dispatchEvent(new MouseEvent("click")),
  },
  {
    type: "action",
    id: "close-repo",
    label: t("cmdk.close_repo"),
    hint: t("cmdk.close_repo_h"),
    run: () => bridge.closeRepo(),
  },
  // Pop the active repository tab out into its own window — the keyboard route
  // to what dragging a tab out of the window does. Listed only when it can
  // run: not on the Dashboard, and never for the window's only tab.
  ...(repoTabsCtrl.activePath && !repoTabsCtrl.dashboardActive && repoTabsCtrl.canPopOut(repoTabsCtrl.activePath)
    ? [
        {
          type: "action",
          id: "move-tab-new-window",
          label: t("cmdk.move_tab_new_window"),
          hint: t("cmdk.move_tab_new_window_h"),
          run: () => void repoTabsCtrl.moveToNewWindow(repoTabsCtrl.activePath!),
        } as ActionItem,
      ]
    : []),
  {
    type: "action",
    id: "toggle-theme",
    label: t("cmdk.toggle_theme"),
    hint: t("cmdk.toggle_theme_h"),
    run: () => {
      settingsCtrl.show(bridge.CUR_REPO as unknown as string);
      settingsCtrl.focusAppearance();
    },
  },
  {
    type: "action",
    id: "about",
    label: t("cmdk.about"),
    hint: t("cmdk.about_h"),
    run: () => aboutCtrl.show(),
  },
  {
    type: "action",
    id: "open-terminal",
    label: t("cmdk.open_terminal"),
    hint: t("cmdk.open_terminal_h"),
    shortcut: formatSpec(ACCELERATORS["open-terminal"]),
    run: () => terminalCtrl.toggle(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "reset-head",
    label: t("cmdk.reset_head"),
    hint: t("cmdk.reset_head_h"),
    run: () => resetHeadCtrl.promptForHash(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "force-push-lease",
    label: t("cmdk.force_push_lease"),
    hint: t("cmdk.force_push_lease_h"),
    run: () => forcePushCtrl.forcePushLease(bridge.CUR_REPO as unknown as string),
  },
  {
    type: "action",
    id: "force-push-override",
    label: t("cmdk.force_push_override"),
    hint: t("cmdk.force_push_override_h"),
    run: () => forcePushCtrl.forcePushOverride(bridge.CUR_REPO as unknown as string),
  },
  // git-filter-repo (backlog M5c): used to be its own permanent red topbar
  // button, the one Tools-worthy feature that wasn't reachable from here —
  // now consistent with every action above it. IN_TAURI branch mirrors the
  // old #filterRepoBtn click handler / menu.rs's "filter-repo" case in
  // src/main.ts (filterRepoCtrl.start() doc comment: this decision belongs
  // to the caller, not the controller).
  {
    type: "action",
    id: "filter-repo",
    label: t("cmdk.filter_repo"),
    hint: t("cmdk.filter_repo_h"),
    run: () => (IN_TAURI ? filterRepoCtrl.start(bridge.CUR_REPO as unknown as string) : filterRepoCtrl.openDemo()),
  },
  // Opens the SAME in-app About panel the update check/install UI lives in
  // (see about.svelte.ts + islands/updater) — mirrors menu.rs's
  // "check-for-updates" item exactly (see src/main.ts's own case for it):
  // open About, then immediately kick off a check.
  {
    type: "action",
    id: "check-for-updates",
    label: t("cmdk.check_updates"),
    hint: t("cmdk.check_updates_h"),
    run: () => {
      aboutCtrl.show();
      updaterCtrl.check();
    },
  },
  // "Install 'gitcat' command in PATH" — macOS/Linux/Windows, the way VS Code
  // puts its own `code` installer in the palette. Hidden in browser design mode
  // (no backend), where install_cli_shim could only return an error.
  ...(IN_TAURI
    ? [
        {
          type: "action",
          id: "install-cli",
          label: t("cmdk.install_cli"),
          hint: t("cmdk.install_cli_h"),
          run: () => void installGitcatCommand(),
        } as ActionItem,
      ]
    : []),
  ];
}

function esc(s: unknown): string {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
}

export const shortSha = (s: unknown) => String(s || "").slice(0, 8);

function matchToks(hay: string, toks: string[]): boolean {
  for (let i = 0; i < toks.length; i++) if (hay.indexOf(toks[i]) < 0) return false;
  return true;
}

/**
 * Rank one action against the query. LOWER IS BETTER, matching `cmdScore`'s
 * convention so the two read the same way.
 *
 * Actions used to have no score at all: they were pushed in table order and
 * that was the order you got, so an action matching only in its HINT could
 * outrank one matching in its LABEL purely by being declared earlier. The
 * reported case was "check update" — `settings_h` is "Theme, cherry-pick
 * defaults, update checks, and this repo's git identity", which contains both
 * tokens, and Settings sits above Check for Updates… in the table.
 *
 * The label is what someone types toward, so every rule here is about the
 * label and the hint only ever breaks a tie — a hint-only match is a penalty,
 * not a bonus. Beyond that: the whole query as an exact label beats it as a
 * prefix beats it appearing anywhere, and a token at a word start beats one
 * buried mid-word ("up" should find "Update", not rank "backup" first).
 *
 * Ties keep table order, because Array#sort is stable and the table is
 * hand-ordered — see `filter`, which sorts ONLY when there is a query.
 */
function actionScore(label: string, toks: string[], q: string): number {
  const lab = label.toLowerCase();
  let s = 0;
  if (lab === q) s -= 400;
  else if (lab.startsWith(q)) s -= 200;
  else if (lab.includes(q)) s -= 80;
  for (const t of toks) {
    const at = lab.indexOf(t);
    if (at < 0) s += 100; // matched in the hint only
    else if (at === 0) s -= 40;
    else if (!/[a-z0-9]/.test(lab[at - 1] ?? "")) s -= 30; // at a word start
    else s -= 10; // mid-word
  }
  return s;
}

const CHECKOUT_PREFIXES = ["checkout", "检出", "체크아웃"];

function parseCheckoutQuery(raw: string): { active: boolean; rest: string; toks: string[] } {
  const lead = (raw || "").trimStart().toLowerCase();
  if (!lead) return { active: false, rest: "", toks: [] };
  if (/^co\s+/.test(lead)) {
    const rest = lead.replace(/^co\s+/, "").trim();
    return { active: true, rest, toks: rest ? rest.split(/\s+/) : [] };
  }
  for (const prefix of CHECKOUT_PREFIXES) {
    if (lead === prefix || lead.startsWith(prefix + " ")) {
      const rest = lead.slice(prefix.length).trim();
      return { active: true, rest, toks: rest ? rest.split(/\s+/) : [] };
    }
  }
  return { active: false, rest: "", toks: [] };
}

function branchScore(name: string, isLocal: boolean, toks: string[], q: string): number {
  const low = name.toLowerCase();
  let s = isLocal ? -20 : 0;
  if (low === q) s -= 500;
  else if (low.startsWith(q)) s -= 300;
  else if (low.includes(q)) s -= 120;
  for (const tok of toks) {
    const at = low.indexOf(tok);
    if (at === 0) s -= 40;
    else if (at > 0 && !/[a-z0-9]/.test(low[at - 1] ?? "")) s -= 30;
    else if (at > 0) s -= 10;
  }
  return s;
}

function buildCheckoutActions(): { item: ActionItem; branch: string; isLocal: boolean }[] {
  const out: { item: ActionItem; branch: string; isLocal: boolean }[] = [];
  const localNames = new Set<string>();
  try {
    const head = sidebarCtrl.head;
    for (const b of sidebarCtrl.locals) {
      if (!b?.name) continue;
      localNames.add(b.name);
      if (b.name === head) continue;
      const ab = [b.ahead ? `↑${b.ahead}` : "", b.behind ? `↓${b.behind}` : ""].filter(Boolean).join(" ");
      const meta = [shortSha(b.sha), ab].filter(Boolean).join(" · ");
      const hint = meta ? `${t("cmdk.checkout_local_h")} · ${meta}` : t("cmdk.checkout_local_h");
      out.push({
        branch: b.name,
        isLocal: true,
        item: {
          type: "action",
          id: `checkout:local:${b.name}`,
          label: t("cmdk.checkout_target", { name: b.name }),
          hint,
          badge: "branch",
          run: () => void sidebarCtrl.checkout(b.name),
        },
      });
    }
    for (const r of sidebarCtrl.remotes) {
      if (!r?.name || r.name.endsWith("/HEAD")) continue;
      const slash = r.name.indexOf("/");
      const shortName = slash >= 0 ? r.name.slice(slash + 1) : r.name;
      if (localNames.has(shortName)) continue;
      out.push({
        branch: r.name,
        isLocal: false,
        item: {
          type: "action",
          id: `checkout:remote:${r.name}`,
          label: t("cmdk.checkout_target", { name: r.name }),
          hint: t("cmdk.checkout_remote_h", { name: shortName }),
          badge: "remote",
          run: () => void sidebarCtrl.checkoutRemote(r.name),
        },
      });
    }
  } catch {
    /* sidebar not ready yet */
  }
  return out;
}

class CmdkState {
  open = $state(false);
  query = $state("");
  results = $state<CmdkResult[]>([]);
  toks = $state<string[]>([]);
  sel = $state(0);
  checkoutMode = $state(false);

  private items: CmdItem[] = [];
  private refs: RefItem[] = [];
  private cacheG: unknown = null;

  private buildCmdIndex(): CmdItem[] {
    const out: CmdItem[] = [];
    const G: any = bridge.G,
      BACKEND: any = bridge.BACKEND;
    const N = G ? G.N : 0;
    for (let r = 0; r < N; r++) {
      let subject: string, sha: string, author: string;
      if (BACKEND) {
        const m = BACKEND.rows[r];
        // A fold row (focus mode) is a run of commits, not one: no sha, no
        // subject, and its oid is its first member's — indexing it would make
        // that member's hash "find" the fold row instead of the commit.
        if (!m || m.fold) continue;
        subject = m.subject;
        sha = m.sha;
        author = (m.an && m.an.n) || "";
      } else {
        subject = bridge.msgOf(r);
        sha = bridge.hhex(r);
        author = bridge.AUTHORS[(Math.imul(r, 2654435761) >>> 5) % bridge.AUTHORS.length].n;
      }
      // Haystack carries the FULL 40-char oid (BACKEND.oids[r]), not just the
      // short display sha, so pasting a full hash into ⌘K matches (#43). The
      // short sha is the oid's 7-char prefix, so a short-hash search still
      // matches via the oid. `sha` (short) stays the item's display field.
      const full = BACKEND && BACKEND.oids && BACKEND.oids[r] ? BACKEND.oids[r] : sha;
      out.push({ type: "commit", row: r, subject, sha, author, hay: (subject + " " + full + " " + author).toLowerCase() });
    }
    return out;
  }

  private buildRefIndex(): RefItem[] {
    const seen = new Set<string>();
    const out: RefItem[] = [];
    const G: any = bridge.G,
      BACKEND: any = bridge.BACKEND;
    const N = G ? G.N : 0;
    const norm = (t: string) => (t === "tag" ? "tag" : t === "remote" ? "remote" : t === "head" ? "head" : "branch");
    if (BACKEND) {
      for (let r = 0; r < N; r++) {
        const m = BACKEND.rows[r];
        if (!m || !m.refs) continue;
        for (const rf of m.refs) {
          if (!rf || seen.has(rf.n)) continue;
          seen.add(rf.n);
          out.push({ type: "ref", name: rf.n, kind: norm(rf.t), row: r, sha: m.sha });
        }
      }
    } else {
      out.push({ type: "ref", name: "HEAD", kind: "head", row: 0, sha: bridge.hhex(0) });
      seen.add("HEAD");
      for (let r = 0; r < N; r++) {
        const g = G.refs[r];
        if (!g || seen.has(g.label)) continue;
        seen.add(g.label);
        out.push({ type: "ref", name: g.label, kind: norm(g.kind), row: r, sha: bridge.hhex(r) });
      }
    }
    // Also index branches/remotes that EXIST but aren't loaded into the graph —
    // i.e. unchecked in the sidebar's branch-visibility filter. Without this, a
    // hidden branch is unsearchable; here it shows up in ⌘K and picking it makes
    // it visible (jump() handles the `hidden` flag). `seen` already holds every
    // loaded ref, so only the genuinely-hidden ones get added.
    try {
      for (const b of sidebarCtrl.locals) {
        if (!b || seen.has(b.name)) continue;
        seen.add(b.name);
        out.push({ type: "ref", name: b.name, kind: "branch", row: -1, sha: b.sha || "", hidden: true });
      }
      for (const r of sidebarCtrl.remotes) {
        if (!r || seen.has(r.name)) continue;
        seen.add(r.name);
        out.push({ type: "ref", name: r.name, kind: "remote", row: -1, sha: (r as { sha?: string }).sha || "", hidden: true });
      }
    } catch {
      /* sidebar not ready yet — the loaded refs above still work */
    }
    return out;
  }

  private cmdScore(it: CmdItem, toks: string[]): number {
    let s = 0;
    const subj = it.subject.toLowerCase(),
      sha = it.sha.toLowerCase();
    for (const t of toks) {
      if (sha.startsWith(t)) s -= 60;
      if (subj.startsWith(t)) s -= 25;
      const p = it.hay.indexOf(t);
      s += p < 0 ? 300 : p;
    }
    return s + it.row * 0.001;
  }

  // Escape-and-highlight the first token match in `text` (recursive, mirrors
  // the legacy hlEsc). Used by the view for both commit/ref rows.
  hl(text: unknown, toks: string[] = this.toks): string {
    const str = String(text);
    if (!toks.length) return esc(str);
    const low = str.toLowerCase();
    let at = -1,
      len = 0;
    for (const t of toks) {
      const i = low.indexOf(t);
      if (i >= 0 && (at < 0 || i < at)) {
        at = i;
        len = t.length;
      }
    }
    if (at < 0) return esc(str);
    return esc(str.slice(0, at)) + "<mark>" + esc(str.slice(at, at + len)) + "</mark>" + this.hl(str.slice(at + len), toks);
  }

  filter(q: string) {
    this.query = q;
    const checkout = parseCheckoutQuery(q);
    this.checkoutMode = checkout.active;
    if (checkout.active) {
      this.toks = checkout.toks;
      const candidates = buildCheckoutActions().filter(
        (c) => !checkout.toks.length || matchToks(c.branch.toLowerCase(), checkout.toks),
      );
      if (checkout.toks.length) {
        candidates.sort(
          (a, b) =>
            branchScore(a.branch, a.isLocal, checkout.toks, checkout.rest) -
            branchScore(b.branch, b.isLocal, checkout.toks, checkout.rest),
        );
      }
      this.results = candidates.slice(0, CMD_CAP).map((c) => c.item);
      this.sel = 0;
      return;
    }

    const trimmed = (q || "").trim().toLowerCase();
    const toks = trimmed ? trimmed.split(/\s+/) : [];
    this.toks = toks;
    const res: CmdkResult[] = [];
    // The static table, plugin-contributed commands (PER-42) and plugin
    // panels (PER-45) are all matched by label+hint and RANKED TOGETHER: a
    // plugin command whose label is what you typed should beat a built-in that
    // only matched in its hint, and the reverse. The two plugin lists are
    // lazily loaded on palette open (see show()), so they are empty until
    // listPlugins() resolves.
    const acts: ActionItem[] = [];
    for (const a of buildActions(toks.length > 0)) {
      if (a.id.startsWith("switcher:")) {
        // Match the repository name, not its parent folders: typing "code"
        // (as in /Users/me/Code/GitCat) must not turn Enter into a repo switch
        // when the user meant a commit. A slash (or Windows backslash) is an
        // explicit path search, so only then does the hint join the haystack.
        const hay = /[/\\]/.test(trimmed) ? a.label + " " + a.hint : a.label;
        if (matchToks(hay.toLowerCase(), toks)) acts.push(a);
      } else if (!toks.length || matchToks((a.label + " " + a.hint).toLowerCase(), toks)) {
        acts.push(a);
      }
    }
    for (const a of pluginCommandsCtrl.actions) {
      if (!toks.length || matchToks((a.label + " " + a.hint).toLowerCase(), toks)) acts.push(a);
    }
    for (const a of pluginPanelsCtrl.actions) {
      if (!toks.length || matchToks((a.label + " " + a.hint).toLowerCase(), toks)) acts.push(a);
    }
    // Only with a query. With none, this list is a hand-ordered menu rather
    // than a search result, and sorting it would be a different feature.
    if (toks.length) acts.sort((a, b) => actionScore(a.label, toks, trimmed) - actionScore(b.label, toks, trimmed));
    for (const a of acts) res.push(a);
    if (!toks.length) {
      for (let i = 0; i < this.refs.length && res.length < REF_DEFAULT; i++) res.push(this.refs[i]);
    } else {
      for (let i = 0; i < this.refs.length && res.length < CMD_CAP; i++) {
        const rf = this.refs[i];
        if (matchToks(rf.name.toLowerCase(), toks)) res.push(rf);
      }
    }
    // A sha inside a fold (focus mode) has no row, so nothing above matched
    // it. The fold index still knows it: offer it, and let goToOid expand it.
    const folded = toks.length === 1 ? this.foldedCommit(toks[0]) : null;
    if (folded && res.length < CMD_CAP) res.push(folded);
    const cap = toks.length ? CMD_CAP : Math.max(CMD_CAP, res.length + RECENT_MIN);
    if (res.length < cap) {
      const buf: CmdItem[] = [];
      for (let i = 0; i < this.items.length; i++) {
        const it = this.items[i];
        if (!toks.length) {
          buf.push(it);
          if (buf.length >= CMD_CAP) break;
        } else if (matchToks(it.hay, toks)) {
          buf.push(it);
          if (buf.length >= CMD_BUF) break;
        }
      }
      if (toks.length) buf.sort((a, b) => this.cmdScore(a, toks) - this.cmdScore(b, toks));
      for (let i = 0; i < buf.length && res.length < cap; i++) res.push(buf[i]);
    }
    this.results = res;
    this.sel = 0;
  }

  private foldedCommit(q: string): CmdItem | null {
    if (!/^[0-9a-f]{7,40}$/.test(q)) return null;
    const idx = (bridge.BACKEND as any)?.foldIndex;
    const oid: string | undefined = idx?.findMember(q);
    if (!oid) return null;
    return {
      type: "commit",
      row: idx.rowOfMember(oid),
      subject: t("cmdk.folded_commit"),
      sha: oid,
      author: t("cmdk.folded_commit_h"),
      hay: oid,
      oid,
    };
  }

  get hasData(): boolean {
    const G: any = bridge.G;
    return !!(G && G.N);
  }

  setSel(i: number) {
    const n = this.results.length;
    if (!n) {
      this.sel = 0;
      return;
    }
    this.sel = ((i % n) + n) % n;
  }

  jump(it: CmdkResult | undefined) {
    if (!it) return;
    if (it.type === "action") {
      if (!it.keepOpen) this.close();
      it.run();
      return;
    }
    if (it.type === "ref" && it.hidden) {
      // A hidden branch (unchecked in the sidebar) has no loaded row — make it
      // VISIBLE so it streams into the graph, rather than jumping to nothing.
      this.close();
      void sidebarCtrl.toggleBranchVisible(
        bridge.CUR_REPO as unknown as string,
        it.kind === "remote" ? "remote" : "local",
        it.name,
      );
      return;
    }
    if (it.type === "commit" && it.oid) {
      this.close();
      bridge.goToOid(it.oid);
      return;
    }
    const row = it.row;
    this.close();
    const G: any = bridge.G;
    if (row == null || row < 0 || !G || row >= G.N) return;
    // Position within the scrollable viewport BELOW the pinned "Uncommitted
    // changes" header (view.cssH-bandH()), not the full canvas height — see
    // legacy/main.ts's bandH() doc comment.
    bridge.state.scrollTarget = bridge.clampScroll(row * bridge.layout.rowH - (bridge.view.cssH - bridge.bandH()) * 0.4);
    bridge.select(row);
    try {
      bridge.cv.focus();
    } catch (_) {
      /* best-effort focus, never blocks the jump */
    }
  }

  // The palette's keyboard scope while it is open (#184).
  //
  // scopedefs.ts has declared this scope — rank 200, modal — since the keymap
  // landed, and nothing ever pushed it, so the contract was inert: with only
  // `global` on the stack there was nothing above the pane chords to stop
  // them, and ⌘1 moved focus to the canvas BEHIND an open palette, leaving a
  // modal on screen that could no longer be typed into.
  //
  // Pushed from the controller rather than the view, per pushScope's own doc:
  // a view-side push lands after the dynamic import resolves, which for a
  // lazily mounted island is a whole chunk fetch of open-but-unscoped.
  private scope: ScopeHandle | null = null;

  show() {
    if (this.cacheG !== bridge.G) {
      this.items = this.buildCmdIndex();
      this.refs = this.buildRefIndex();
      this.cacheG = bridge.G;
    }
    this.open = true;
    // No `el`: the panel is the view's, and this scope does not need to trap
    // Tab or focus into anything — the input is already focused by the time
    // this runs. No restoreFocus either, and that one is not a nicety:
    // `jump()` calls close() BEFORE running the action or selecting the row,
    // so restoring focus on release would land it in the middle of whatever
    // the palette was used to do.
    this.scope ??= keymap.pushScope("palette", { restoreFocus: false });
    this.filter("");
    // Lazily pull in plugin-contributed palette commands AND panels, then
    // re-run the current filter so they appear (both cached after the first
    // open). Two independent lazy loads, each re-filters when it resolves.
    void pluginCommandsCtrl.ensureLoaded().then(() => {
      if (this.open) this.filter(this.query);
    });
    void pluginPanelsCtrl.ensureLoaded().then(() => {
      if (this.open) this.filter(this.query);
    });
    if (IN_TAURI) {
      void projectSwitcherCtrl.loadTrackedRepos().then(() => {
        if (this.open && this.query.trim()) this.filter(this.query);
      });
    }
  }

  checkoutRef(it: CmdkResult | undefined) {
    if (!it || it.type !== "ref") return;
    if (it.kind !== "branch" && it.kind !== "remote") return;
    this.close();
    if (it.kind === "remote") void sidebarCtrl.checkoutRemote(it.name);
    else void sidebarCtrl.checkout(it.name);
  }

  close() {
    this.open = false;
    this.checkoutMode = false;
    this.scope?.release();
    this.scope = null;
  }

  toggle() {
    this.open ? this.close() : this.show();
  }
}

export const cmdkCtrl = new CmdkState();

// Review nit: when the plugin registry is force-reloaded (install/enable/
// disable), refresh an already-open palette in place so the change shows up
// without reopening ⌘K. Wired here (not via a cmdkCtrl import inside
// plugincommands) to keep that module free of a runtime cycle back into this one.
pluginCommandsCtrl.onActionsChanged = () => {
  if (cmdkCtrl.open) cmdkCtrl.filter(cmdkCtrl.query);
};
// Same live-refresh seam for plugin PANELS (PER-45) — a force reload of the
// panel registry (install/enable/remove) re-filters an already-open palette in
// place. Wired here, not via a cmdkCtrl import inside pluginpanels, to keep
// that module free of a runtime cycle back into this one.
pluginPanelsCtrl.onActionsChanged = () => {
  if (cmdkCtrl.open) cmdkCtrl.filter(cmdkCtrl.query);
};
