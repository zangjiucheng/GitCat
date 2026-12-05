<script lang="ts">
  import { onMount } from "svelte";
  import { repoTabsCtrl } from "./repotabs.svelte.ts";
  import { dashboardCtrl, repoBasename, isWslPath } from "../dashboard/dashboard.svelte.ts";
  import { contextMenuCtrl } from "../contextmenu/contextmenu.svelte.ts";
  import { repoMenuItems } from "../contextmenu/repoitems.ts";
  import * as bridge from "../../legacy/bridge";
  import { t } from "@/i18n/i18n.svelte.ts";
  import { keymap } from "@/keymap/registry.ts";
  import LayoutGrid from "@lucide/svelte/icons/layout-grid";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";

  let dragPath = $state<string | null>(null);
  let dragOverPath = $state<string | null>(null);
  let searchEl: HTMLInputElement | undefined = $state();

  // The overview covers the repository panes. Keep their shortcuts and focus
  // out of reach until the user returns to a repository tab.
  $effect(() => {
    if (!repoTabsCtrl.dashboardActive) return;
    const root = document.getElementById("repoTabsMount");
    const scope = keymap.pushScope("modal", {
      el: root, autoFocus: false, restoreFocus: false,
      onEscape: () => {
        if (repoTabsCtrl.activePath) void repoTabsCtrl.selectTab(repoTabsCtrl.activePath);
      },
    });
    const panes = Array.from(document.querySelectorAll<HTMLElement>(".app > :not(#repoTabsMount)"));
    const previous = panes.map((el) => el.inert);
    panes.forEach((el) => { el.inert = true; });
    return () => {
      scope.release();
      panes.forEach((el, i) => { el.inert = previous[i]; });
    };
  });

  onMount(() => {
    const onFocus = () => void repoTabsCtrl.refreshStatuses();
    window.addEventListener("focus", onFocus);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void repoTabsCtrl.refreshStatuses();
    }, 30_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(timer);
    };
  });

  $effect(() => {
    if (repoTabsCtrl.dashboardActive && searchEl) {
      const el = searchEl;
      requestAnimationFrame(() => el.focus());
    }
  });

  function isEditableOrTerminal(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.closest("input, textarea, select, [contenteditable='true'], .xterm")) return true;
    return false;
  }

  function hasOpenModal(): boolean {
    return Boolean(document.querySelector(".scrim.on"));
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || document.body.classList.contains("diff-only")) return;

    // Ctrl+Tab / Ctrl+Shift+Tab cycles across [Dashboard, ...tabs].
    if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
      if (hasOpenModal()) return;
      e.preventDefault();
      repoTabsCtrl.cycleTab(e.shiftKey ? -1 : 1);
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;

    // ⌘⇧[ / ⌘⇧] (Ctrl+Shift+[ / ]) — standard tab previous / next.
    if (e.shiftKey && !e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
      if (hasOpenModal() || isEditableOrTerminal(e.target)) return;
      e.preventDefault();
      repoTabsCtrl.cycleTab(e.code === "BracketLeft" ? -1 : 1);
      return;
    }

    // ⌘⌥0 (Dashboard) and ⌘⌥1..9 (open repo tabs) — deliberately uses Alt so
    // it never collides with ⌘1..3 pane focus (src/keymap/bindings.ts).
    if (e.altKey && !e.shiftKey && /^Digit[0-9]$/.test(e.code)) {
      if (hasOpenModal()) return;
      e.preventDefault();
      repoTabsCtrl.selectByIndex(Number(e.code.slice(5)));
      return;
    }

    // ⌘T / Ctrl+T — open repository in a new tab.
    if (!e.shiftKey && !e.altKey && e.code === "KeyT") {
      if (hasOpenModal() || isEditableOrTerminal(e.target)) return;
      e.preventDefault();
      repoTabsCtrl.openNewTab();
    }
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key !== "Enter") return;
    const first = dashboardCtrl.filteredRows[0];
    if (first && !first.error) {
      e.preventDefault();
      void repoTabsCtrl.selectTab(first.path);
    }
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="rt-bar" role="tablist" aria-label={t("repotabs.tabbar_aria")}>
  <button
    class="rt-tab rt-dash"
    class:active={repoTabsCtrl.dashboardActive}
    role="tab"
    aria-selected={repoTabsCtrl.dashboardActive}
    title={t("repotabs.dashboard_tip")}
    onclick={() => repoTabsCtrl.selectDashboard()}
  >
    <LayoutGrid class="rt-ic" size={13} aria-hidden="true" />
    <span>{t("repotabs.dashboard")}</span>
    {#if repoTabsCtrl.dirtyCount > 0}
      <span class="rt-dirty-count" title={t("repotabs.dirty_tip")}>{repoTabsCtrl.dirtyCount}</span>
    {/if}
  </button>

  <div class="rt-scroll">
    {#each repoTabsCtrl.tabs as tab (tab.path)}
      {@const active = !repoTabsCtrl.dashboardActive && repoTabsCtrl.activePath === tab.path}
      {@const name = repoBasename(tab.path)}
      <div
        class="rt-tab"
        class:active
        class:drag-over={dragOverPath === tab.path && dragPath !== tab.path}
        role="tab"
        tabindex="0"
        aria-selected={active}
        aria-busy={repoTabsCtrl.switching && active}
        title={tab.error ? `${tab.path}\n${tab.error}` : tab.path}
        draggable="true"
        onclick={() => void repoTabsCtrl.selectTab(tab.path)}
        onauxclick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            void repoTabsCtrl.closeTab(tab.path);
          }
        }}
        oncontextmenu={(e) => {
          e.preventDefault();
          contextMenuCtrl.open(repoMenuItems(tab.path), e.clientX, e.clientY);
        }}
        onkeydown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void repoTabsCtrl.selectTab(tab.path);
          }
        }}
        ondragstart={(e) => {
          dragPath = tab.path;
          e.dataTransfer?.setData("text/plain", tab.path);
        }}
        ondragover={(e) => {
          if (!dragPath || dragPath === tab.path) return;
          e.preventDefault();
          dragOverPath = tab.path;
        }}
        ondragleave={() => {
          if (dragOverPath === tab.path) dragOverPath = null;
        }}
        ondrop={(e) => {
          e.preventDefault();
          if (dragPath && dragPath !== tab.path) {
            repoTabsCtrl.moveTab(dragPath, tab.path);
          }
          dragPath = null;
          dragOverPath = null;
        }}
        ondragend={() => {
          dragPath = null;
          dragOverPath = null;
        }}
      >
        <span class="rt-name">{name}</span>
        {#if tab.error}<span class="rt-conflict" aria-label={tab.error}>&#9888;</span>{/if}
        {#if tab.status?.branch}
          <span class="rt-branch mono">{tab.status.branch}</span>
        {/if}
        {#if tab.status && (tab.status.ahead || tab.status.behind)}
          <span class="rt-ab mono">
            {#if tab.status.ahead}&#8593;{tab.status.ahead}{/if}{#if tab.status.behind}&#8595;{tab.status.behind}{/if}
          </span>
        {/if}
        {#if tab.status && tab.status.conflicted > 0}
          <span class="rt-conflict" title={t("repotabs.conflicted_tip", { n: tab.status.conflicted })}>&#9888;</span>
        {:else if tab.status?.dirty}
          <span class="rt-dot" title={t("repotabs.dirty_tip")}></span>
        {/if}
        <button
          class="rt-close"
          type="button"
          title={t("repotabs.close_tab")}
          aria-label={t("repotabs.close_tab_named", { name })}
          disabled={repoTabsCtrl.switching}
          onclick={(e) => {
            e.stopPropagation();
            void repoTabsCtrl.closeTab(tab.path);
          }}
        >
          <X size={11} aria-hidden="true" />
        </button>
      </div>
    {/each}
  </div>

  <button
    class="rt-add"
    type="button"
    title={t("repotabs.add_tab_tip")}
    aria-label={t("repotabs.add_tab_tip")}
    disabled={repoTabsCtrl.switching}
    onclick={() => repoTabsCtrl.openNewTab()}
  >
    <Plus size={14} aria-hidden="true" />
  </button>
</div>

{#if repoTabsCtrl.dashboardActive}
  <section class="rt-dash-pane" aria-label={t("dashboard.title")}>
    <div class="rt-dash-inner">
      <header class="rt-dash-head">
        <div>
          <h2>{t("dashboard.title")}</h2>
          <p class="mut">{t("repotabs.dashboard_hint")}</p>
        </div>
        <div class="rt-dash-actions">
          <button
            class="btn ghost"
            type="button"
            title={t("repotabs.refresh_all_tip")}
            disabled={dashboardCtrl.loading}
            onclick={() => {
              void dashboardCtrl.refresh(true);
              void repoTabsCtrl.refreshStatuses();
            }}
          >
            <RefreshCw class="ico" size={13} aria-hidden="true" />
            {t("repotabs.refresh_all")}
          </button>
          <button
            class="btn rt-db-add"
            type="button"
            disabled={dashboardCtrl.addBusy}
            onclick={() => dashboardCtrl.addRepository()}
          >
            {#if dashboardCtrl.addBusy}<span class="spinner"></span>{/if} &#65291; {t("dashboard.add")}
          </button>
        </div>
      </header>

      {#if dashboardCtrl.loading && dashboardCtrl.rows.length === 0}
        <div class="log-row"><span class="spinner"></span><span class="msg mut">{t("dashboard.loading_repos")}</span></div>
      {:else if dashboardCtrl.error}
        <div class="log-row"><span class="ic">&#9888;</span><span class="msg mut">{dashboardCtrl.error}</span></div>
      {:else if dashboardCtrl.rows.length === 0}
        <div class="log-row"><span class="msg mut">{t("dashboard.empty")}</span></div>
      {:else}
        <input
          class="db-search mono rt-dash-search"
          type="text"
          placeholder={t("dashboard.search_ph")}
          bind:value={dashboardCtrl.query}
          bind:this={searchEl}
          onkeydown={onSearchKey}
          spellcheck="false"
          autocomplete="off"
        />
        {#if dashboardCtrl.filteredRows.length === 0}
          <div class="log-row"><span class="msg mut">{t("dashboard.no_match", { q: dashboardCtrl.query })}</span></div>
        {:else}
          <div class="rt-dash-grid">
            {#each dashboardCtrl.filteredRows as r (r.path)}
              {@const inTab = repoTabsCtrl.hasTab(r.path)}
              <div class="db-item rt-dash-card" class:broken={!!r.error} class:in-tab={inTab}>
                <div class="db-main">
                  <div class="db-name-row">
                    <span class="db-name" title={r.path}>{repoBasename(r.path)}</span>
                    {#if inTab}
                      <span class="row-chip rt-open-chip">{t("repotabs.in_tab_badge")}</span>
                    {/if}
                    {#if isWslPath(r.path)}
                      <span class="row-chip wsl" title={t("dashboard.wsl_tip")}>WSL</span>
                    {/if}
                    {#if r.status?.branch}
                      <span class="row-chip head">{r.status.branch}</span>
                    {:else if r.status?.detached}
                      <span class="row-chip">{t("dashboard.detached")}</span>
                    {/if}
                    {#if r.status && (r.status.ahead || r.status.behind)}
                      <span class="db-ab mono"
                        >{#if r.status.ahead}<b>&#8593;{r.status.ahead}</b>{/if}{#if r.status.ahead && r.status.behind}&#183;{/if}{#if r.status
                          .behind}<b>&#8595;{r.status.behind}</b>{/if}</span
                      >
                    {/if}
                    {#if r.status?.dirty}<span class="row-chip dirty" title={t("dashboard.dirty_tip")}>{t("dashboard.dirty")}</span>{/if}
                    {#if r.status && r.status.conflicted > 0}
                      <span class="row-chip dirty" title={t("dashboard.conflicted_tip", { n: r.status.conflicted })}>&#9888; {t("dashboard.conflicted")}</span>
                    {/if}
                  </div>
                  <div class="db-path mut mono" title={r.path}>{r.path}</div>
                  {#if r.status?.lastSubject}
                    <div class="db-sub mut">
                      {r.status.lastSubject} &#183; {bridge.relTime(r.status.lastCommitTime ?? 0)}{#if r.loading}
                        <span class="spinner"></span>{/if}
                    </div>
                  {:else if r.loading}
                    <div class="db-sub mut"><span class="spinner"></span> {t("dashboard.reading_status")}</div>
                  {:else if r.error}
                    <div class="db-sub db-broken">&#9888; {r.error}</div>
                  {/if}
                </div>
                <div class="db-act">
                  <button class="btn" type="button" disabled={!!r.error} onclick={() => void repoTabsCtrl.selectTab(r.path)}>
                    {inTab ? t("repotabs.switch_to_tab") : t("repotabs.open_in_tab")}
                  </button>
                  <button
                    type="button"
                    disabled={!!r.error}
                    title={t("dashboard.new_window_tip")}
                    onclick={() => dashboardCtrl.openRepositoryInNewWindow(r.path)}>{t("dashboard.new_window")}</button
                  >
                  <button type="button" disabled={dashboardCtrl.removingPath === r.path} onclick={() => dashboardCtrl.removeRepository(r.path)}>
                    {#if dashboardCtrl.removingPath === r.path}<span class="spinner"></span>{:else}{t("common.remove")}{/if}
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </div>
  </section>
{/if}
