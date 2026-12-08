<script lang="ts">
  import { projectSwitcherCtrl } from "./projectswitcher.svelte.ts";
  import { keymap } from "@/keymap/registry.ts";
  import { formatSpec } from "@/keymap/label.ts";
  import { platform } from "@/keymap/platform.ts";
  import { t } from "@/i18n/i18n.svelte.ts";
  import Search from "@lucide/svelte/icons/search";
  import FolderPlus from "@lucide/svelte/icons/folder-plus";
  import LayoutGrid from "@lucide/svelte/icons/layout-grid";

  const isMac = platform() === "macos";

  let panelEl: HTMLDivElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  const QUICK_MAX = 9;

  $effect(() => {
    if (!projectSwitcherCtrl.open) return;
    const scope = keymap.pushScope("modal", {
      el: panelEl ?? null,
      autoFocus: false,
      restoreFocus: true,
      onEscape: () => projectSwitcherCtrl.close(),
    });
    const frame = requestAnimationFrame(() => {
      if (projectSwitcherCtrl.open) inputEl?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      scope.release();
    };
  });

  $effect(() => {
    void projectSwitcherCtrl.sel;
    if (!listEl) return;
    const row = listEl.querySelector<HTMLElement>(".cmdk-row.on");
    row?.scrollIntoView({ block: "nearest" });
  });

  function isMod(e: KeyboardEvent): boolean {
    return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  }

  function onPanelKeydown(e: KeyboardEvent) {
    if (isMod(e) && !e.altKey && !e.shiftKey && e.code === "KeyP") {
      e.preventDefault();
      e.stopPropagation();
      projectSwitcherCtrl.close();
    }
  }

  function onInputKeydown(e: KeyboardEvent) {
    if (e.altKey && !e.metaKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code)) {
      const n = Number(e.code.slice(5));
      const item = projectSwitcherCtrl.items[n - 1];
      e.preventDefault();
      if (item) projectSwitcherCtrl.select(item);
      return;
    }
    if (e.key === "ArrowDown" || (isMac && e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n")) {
      e.preventDefault();
      projectSwitcherCtrl.setSel(projectSwitcherCtrl.sel + 1);
    } else if (e.key === "ArrowUp" || (isMac && e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "p")) {
      e.preventDefault();
      projectSwitcherCtrl.setSel(projectSwitcherCtrl.sel - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      projectSwitcherCtrl.setSel(0);
    } else if (e.key === "End") {
      e.preventDefault();
      projectSwitcherCtrl.setSel(projectSwitcherCtrl.items.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = projectSwitcherCtrl.items[projectSwitcherCtrl.sel];
      if (item) {
        projectSwitcherCtrl.select(item, { newWindow: isMod(e) });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      projectSwitcherCtrl.close();
    }
  }

  let lastX = -1;
  let lastY = -1;
  function onListMousemove(e: MouseEvent) {
    if (e.clientX === lastX && e.clientY === lastY) return;
    lastX = e.clientX;
    lastY = e.clientY;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".cmdk-row");
    if (row) {
      const i = Number(row.dataset.i);
      if (i !== projectSwitcherCtrl.sel) projectSwitcherCtrl.setSel(i);
    }
  }

  function onListClick(e: MouseEvent) {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".cmdk-row");
    if (row) {
      const item = projectSwitcherCtrl.items[Number(row.dataset.i)];
      projectSwitcherCtrl.select(item, { newWindow: e.metaKey || e.ctrlKey });
    }
  }
</script>

<div class="cmdk ps-modal" class:on={projectSwitcherCtrl.open} aria-hidden={!projectSwitcherCtrl.open}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="cmdk-scrim" onclick={() => projectSwitcherCtrl.close()}></div>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="cmdk-panel"
    role="dialog"
    aria-modal="true"
    aria-label={t("projectswitcher.title")}
    bind:this={panelEl}
    onkeydown={onPanelKeydown}
  >
    <div class="cmdk-inp">
      <Search class="mag" size={15} aria-hidden="true" />
      <input
        bind:this={inputEl}
        type="text"
        placeholder={t("projectswitcher.search_ph")}
        spellcheck="false"
        autocomplete="off"
        autocorrect="off"
        value={projectSwitcherCtrl.query}
        oninput={(e) => projectSwitcherCtrl.setQuery((e.target as HTMLInputElement).value)}
        onkeydown={onInputKeydown}
      />
      <kbd>esc</kbd>
    </div>

    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div
      class="cmdk-list"
      role="listbox"
      aria-label={t("projectswitcher.aria_list")}
      bind:this={listEl}
      onclick={onListClick}
      onmousemove={onListMousemove}
    >
      {#if !projectSwitcherCtrl.items.length}
        <div class="cmdk-empty">
          {#if projectSwitcherCtrl.loading}
            <span class="spinner"></span> {t("projectswitcher.loading")}
          {:else if projectSwitcherCtrl.query.trim()}
            {t("projectswitcher.empty_nomatch")}
          {:else}
            {t("projectswitcher.empty_norepos")}
          {/if}
        </div>
      {:else}
        {#each projectSwitcherCtrl.items as item, i (item.path)}
          <div
            class="cmdk-row ps-row"
            class:on={i === projectSwitcherCtrl.sel}
            data-i={i}
            role="option"
            aria-selected={i === projectSwitcherCtrl.sel}
          >
            <span class="cmdk-num" aria-hidden="true">{i < QUICK_MAX ? i + 1 : ""}</span>
            <span class="kind" class:ps-open={item.openTab} class:ps-repo={!item.openTab}>
              {item.openTab ? t("projectswitcher.kind_open") : t("projectswitcher.kind_repo")}
            </span>
            <div class="main">
              <div class="ttl ps-ttl">
                <span class="ps-name">{@html projectSwitcherCtrl.hl(item.name)}</span>
                {#if item.branch}
                  <span class="ps-branch mono">{@html projectSwitcherCtrl.hl(item.branch)}</span>
                {/if}
                {#if item.ahead || item.behind}
                  <span class="ps-ab mono">
                    {#if item.ahead}&#8593;{item.ahead}{/if}{#if item.behind}&#8595;{item.behind}{/if}
                  </span>
                {/if}
                {#if item.conflicted > 0}
                  <span class="ps-conflict" title={t("repotabs.conflicted_tip", { n: item.conflicted })}>&#9888;</span>
                {:else if item.dirty}
                  <span class="ps-dot" title={t("repotabs.dirty_tip")}></span>
                {/if}
              </div>
              <div class="sub">{@html projectSwitcherCtrl.hl(item.path)}</div>
            </div>
            {#if item.active}
              <span class="ps-active-badge">{t("projectswitcher.active_badge")}</span>
            {:else if item.tabIndex != null}
              <kbd class="cmdk-kbd">{formatSpec(`Mod+Alt+Digit${item.tabIndex}`)}</kbd>
            {/if}
          </div>
        {/each}
      {/if}
    </div>

    <div class="cmdk-foot ps-foot">
      <span><kbd>&#8593;</kbd><kbd>&#8595;</kbd> {t("cmdk.foot_navigate")}</span>
      <span><kbd>&#8629;</kbd> {t("projectswitcher.foot_switch")}</span>
      <span><kbd>{t("projectswitcher.foot_new_win_key")}</kbd> {t("projectswitcher.foot_new_win")}</span>
      <span class="sp ps-foot-acts">
        <button type="button" class="ps-foot-btn" onclick={() => projectSwitcherCtrl.openDashboard()}>
          <LayoutGrid size={12} aria-hidden="true" />
          {t("repotabs.dashboard")}
        </button>
        <button type="button" class="ps-foot-btn" onclick={() => projectSwitcherCtrl.openFolder()}>
          <FolderPlus size={12} aria-hidden="true" />
          {t("projectswitcher.open_folder")}
        </button>
      </span>
    </div>
  </div>
</div>
