import { repoTabsCtrl } from "@/islands/repotabs/repotabs.svelte.ts";
import { projectSwitcherCtrl } from "@/islands/projectswitcher/projectswitcher.svelte.ts";
import { SHORTCUTS } from "./shortcuts.ts";
import type { Binding } from "./types.ts";

function run(action: () => void): false | void {
  if (document.body.classList.contains("diff-only") || repoTabsCtrl.switching) return false;
  action();
}

type TabAction = Pick<Binding, "id" | "chords" | "labelKey" | "run"> & { hidden?: boolean; textGuarded?: boolean };
const actions: TabAction[] = [
  { id: "tabs.next", chords: [SHORTCUTS.repoNext], labelKey: "repotabs.next_tab", run: () => run(() => repoTabsCtrl.cycleTab(1)) },
  { id: "tabs.previous", chords: [SHORTCUTS.repoPrevious], labelKey: "repotabs.previous_tab", run: () => run(() => repoTabsCtrl.cycleTab(-1)) },
  { id: "tabs.nextVim", chords: [SHORTCUTS.repoNextVim], labelKey: "repotabs.next_tab", textGuarded: true, run: () => run(() => repoTabsCtrl.cycleProjectTab(1)) },
  { id: "tabs.previousVim", chords: [SHORTCUTS.repoPreviousVim], labelKey: "repotabs.previous_tab", textGuarded: true, run: () => run(() => repoTabsCtrl.cycleProjectTab(-1)) },
  { id: "tabs.new", chords: [SHORTCUTS.repoNew], labelKey: "repotabs.add_tab", run: () => run(() => repoTabsCtrl.openNewTab()) },
  { id: "tabs.close", chords: [SHORTCUTS.repoClose], labelKey: "repotabs.close_tab", run: () => {
    if (repoTabsCtrl.dashboardActive || !repoTabsCtrl.activePath) return false;
    return run(() => { void repoTabsCtrl.closeTab(repoTabsCtrl.activePath!); });
  } },
  { id: "tabs.dashboard", chords: [SHORTCUTS.repoDashboard], labelKey: "repotabs.dashboard", run: () => run(() => repoTabsCtrl.selectDashboard()) },
  { id: "tabs.switchProject", chords: [SHORTCUTS.repoSwitch], labelKey: "projectswitcher.title", run: () => run(() => projectSwitcherCtrl.toggle()) },
  ...Array.from({ length: 9 }, (_, i) => ({
    id: `tabs.select${i + 1}`, chords: [`Mod+Alt+Digit${i + 1}`], labelKey: "repotabs.select_tab",
    hidden: i > 0,
    run: () => {
      if (!repoTabsCtrl.tabs[i]) return false;
      return run(() => repoTabsCtrl.selectByIndex(i + 1));
    },
  })),
  { id: "tabs.nextBracket", chords: ["Mod+Shift+BracketRight"], labelKey: "repotabs.next_tab", hidden: true, textGuarded: true, run: () => run(() => repoTabsCtrl.cycleTab(1)) },
  { id: "tabs.previousBracket", chords: ["Mod+Shift+BracketLeft"], labelKey: "repotabs.previous_tab", hidden: true, textGuarded: true, run: () => run(() => repoTabsCtrl.cycleTab(-1)) },
];

// Dashboard stops repository-pane bindings. Tab actions remain reachable in
// its own scope; dialogs, palette and terminal scopes stop both sets.
export const REPOSITORY_BINDINGS: Binding[] = actions.flatMap((action, i) =>
  (["global", "repositories"] as const).map((scope) => {
    const { hidden, textGuarded, ...binding } = action;
    return {
      ...binding, id: scope === "global" ? binding.id : `${binding.id}.overview`, scope,
      dispatch: "js", ...(textGuarded ? {} : { allowInTextInput: true }),
      when: ["noScrimOpen", "noPopoverOpen", "notInTerminal", ...(textGuarded ? ["notTextInputOrSelect" as const] : [])],
      help: { section: "view", order: 40 + i, ...(scope !== "global" || hidden ? { hidden: true } : {}) },
    } as Binding;
  }),
);
