<script lang="ts">
  // "Check out files from another branch" picker. Opened from the sidebar's
  // branch context menu (non-current branches only). Reuses the shared
  // .scrim/.modal chrome; only the route chips and file rows are local.
  import { branchFilesCtrl } from "./branchfiles.svelte.ts";
  import { t } from "@/i18n/i18n.svelte.ts";
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import Search from "@lucide/svelte/icons/search";
  import FileDown from "@lucide/svelte/icons/file-down";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";

  let searchEl = $state<HTMLInputElement | undefined>();
  let selectAllEl = $state<HTMLInputElement | undefined>();

  function onKeydown(e: KeyboardEvent) {
    if (!branchFilesCtrl.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      branchFilesCtrl.close();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void branchFilesCtrl.apply();
    }
  }

  // Focus the filter as soon as the picker opens — the list can be long, and
  // typing a path fragment is the fastest way through it.
  $effect(() => {
    if (branchFilesCtrl.open) searchEl?.focus();
  });

  // Native tri-state select-all: `indeterminate` is a DOM property, not an
  // attribute, so it has to be mirrored from the derived selection state.
  $effect(() => {
    if (selectAllEl) {
      selectAllEl.indeterminate =
        branchFilesCtrl.someVisibleSelected && !branchFilesCtrl.allVisibleSelected;
    }
  });

  function statusTitle(status: string): string {
    switch (status) {
      case "A":
        return t("branchfiles.status_a");
      case "M":
        return t("branchfiles.status_m");
      case "D":
        return t("branchfiles.status_d");
      case "R":
        return t("branchfiles.status_r");
      case "C":
        return t("branchfiles.status_c");
      case "T":
        return t("branchfiles.status_t");
      default:
        return status;
    }
  }

  function dirOf(path: string): string {
    const i = path.lastIndexOf("/");
    return i < 0 ? "" : path.slice(0, i + 1);
  }

  function baseOf(path: string): string {
    const i = path.lastIndexOf("/");
    return i < 0 ? path : path.slice(i + 1);
  }
</script>

<svelte:window on:keydown={onKeydown} />

<div class="scrim" class:on={branchFilesCtrl.open}>
  <div class="modal branchfiles" role="dialog" aria-modal="true" aria-labelledby="bf-title">
    <div class="modal-head">
      <div class="bf-head-ico"><FileDown size={19} aria-hidden="true" /></div>
      <div class="bf-head-main">
        <h3 id="bf-title">{t("branchfiles.title")}</h3>
        <p>{t("branchfiles.subtitle", { branch: branchFilesCtrl.source })}</p>
      </div>
    </div>

    <div class="modal-body">
      <div class="bf-route" aria-hidden="true">
        <span class="bf-chip source"><GitBranch size={12} />{branchFilesCtrl.source}</span>
        <span class="bf-arrow">&#8594;</span>
        <span class="bf-chip">
          {#if branchFilesCtrl.head}{branchFilesCtrl.head}{:else}{t("branchfiles.detached")}{/if}
        </span>
      </div>

      <div class="bf-warning">
        <TriangleAlert size={15} aria-hidden="true" />
        <span>{t("branchfiles.warning")}</span>
      </div>

      <div class="bf-toolbar">
        <label class="bf-search">
          <Search size={14} aria-hidden="true" />
          <input
            bind:this={searchEl}
            bind:value={branchFilesCtrl.query}
            type="search"
            placeholder={t("branchfiles.search_ph")}
            spellcheck="false"
            autocomplete="off"
            aria-label={t("branchfiles.search_ph")}
            disabled={branchFilesCtrl.loading || branchFilesCtrl.applying}
          />
        </label>
        <label class="bf-all">
          <input
            bind:this={selectAllEl}
            type="checkbox"
            checked={branchFilesCtrl.allVisibleSelected}
            disabled={branchFilesCtrl.loading || branchFilesCtrl.applying || branchFilesCtrl.filtered.length === 0}
            onchange={() => branchFilesCtrl.toggleAllVisible()}
          />
          <span>{t("branchfiles.select_all")}</span>
        </label>
      </div>

      <div class="bf-meta">
        <span>{t("branchfiles.files_count", { total: branchFilesCtrl.files.length })}</span>
        {#if branchFilesCtrl.query.trim()}
          <span class="mut">{t("branchfiles.matching", { n: branchFilesCtrl.filtered.length })}</span>
        {/if}
      </div>

      {#if branchFilesCtrl.loading}
        <div class="bf-state"><span class="spinner"></span><span class="mut">{t("branchfiles.loading")}</span></div>
      {:else if branchFilesCtrl.error}
        <div class="bf-error">
          <div>{branchFilesCtrl.error}</div>
          <button class="btn ghost" onclick={() => branchFilesCtrl.retry()}>{t("branchfiles.retry")}</button>
        </div>
      {:else if branchFilesCtrl.files.length === 0}
        <div class="bf-state bf-empty">
          <GitBranch size={22} aria-hidden="true" />
          <div>{t("branchfiles.empty", { branch: branchFilesCtrl.source })}</div>
        </div>
      {:else if branchFilesCtrl.filtered.length === 0}
        <div class="bf-state bf-empty">
          <Search size={20} aria-hidden="true" />
          <div>{t("branchfiles.no_match", { q: branchFilesCtrl.query.trim() })}</div>
        </div>
      {:else}
        <div class="bf-list" role="group" aria-label={t("branchfiles.list_aria")}>
          {#each branchFilesCtrl.filtered as f (f.path)}
            <label class="bf-row" title={f.path}>
              <input
                type="checkbox"
                checked={!!branchFilesCtrl.selected[f.path]}
                disabled={branchFilesCtrl.applying}
                onchange={() => branchFilesCtrl.toggle(f.path)}
              />
              <span class="bf-badge" data-status={f.status} title={statusTitle(f.status)}>{f.status}</span>
              <span class="bf-path">
                {#if dirOf(f.path)}<span class="bf-dir">{dirOf(f.path)}</span>{/if}<span class="bf-base">{baseOf(f.path)}</span>
              </span>
              <span class="bf-status mut">{statusTitle(f.status)}</span>
            </label>
          {/each}
        </div>
      {/if}

      {#if branchFilesCtrl.truncated}
        <div class="bf-truncated">{t("branchfiles.truncated")}</div>
      {/if}
    </div>

    <div class="modal-foot">
      <span class="bf-foot-count mut">
        {t("branchfiles.footer_count", { n: branchFilesCtrl.selectedCount })}
      </span>
      <button class="btn ghost" disabled={branchFilesCtrl.applying} onclick={() => branchFilesCtrl.close()}>
        {t("common.cancel")}
      </button>
      <button
        class="btn"
        disabled={branchFilesCtrl.applying || branchFilesCtrl.loading || branchFilesCtrl.selectedCount === 0}
        onclick={() => branchFilesCtrl.apply()}
      >
        {#if branchFilesCtrl.applying}
          <span class="spinner"></span> {t("branchfiles.applying", { n: branchFilesCtrl.selectedCount })}
        {:else}
          {t("branchfiles.apply", { n: branchFilesCtrl.selectedCount })}
        {/if}
      </button>
    </div>
  </div>
</div>

<style>
  .modal.branchfiles {
    width: min(720px, 96vw);
  }
  .modal.branchfiles :global(.modal-head) {
    background: color-mix(in srgb, var(--accent) 9%, var(--panel));
  }
  .bf-head-ico {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex: none;
    border-radius: var(--r-control);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .bf-head-main {
    min-width: 0;
  }
  .bf-route {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
    font-size: 12px;
  }
  .bf-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 46%;
    padding: 4px 9px;
    border-radius: var(--r-pill);
    border: 1px solid var(--border);
    font-family: var(--mono);
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bf-chip.source {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .bf-arrow {
    color: var(--muted);
  }
  .bf-warning {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    padding: 9px 11px;
    margin-bottom: 12px;
    border-radius: var(--r-control);
    border: 1px solid color-mix(in srgb, var(--warning) 34%, transparent);
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    color: var(--text);
    font-size: 12px;
    line-height: 1.5;
  }
  .bf-warning :global(svg) {
    flex: none;
    margin-top: 1px;
    color: var(--warning);
  }
  .bf-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .bf-search {
    display: flex;
    align-items: center;
    gap: 7px;
    flex: 1;
    min-width: 0;
    padding: 0 10px;
    border-radius: var(--r-control);
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
  }
  .bf-search:focus-within {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  }
  .bf-search input {
    flex: 1;
    min-width: 0;
    padding: 8px 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    font-size: 12px;
  }
  .bf-search input::-webkit-search-cancel-button {
    display: none;
  }
  .bf-all {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    font-size: 12px;
    color: var(--muted);
    cursor: pointer;
  }
  .bf-meta {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin: 8px 2px 6px;
    font-size: 11px;
    color: var(--muted);
  }
  .bf-list {
    max-height: min(46vh, 380px);
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--r-panel);
    background: var(--bg);
  }
  .bf-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  }
  .bf-row:last-child {
    border-bottom: 0;
  }
  .bf-row:hover {
    background: color-mix(in srgb, var(--accent) 7%, transparent);
  }
  .bf-row input {
    flex: none;
    margin: 0;
    cursor: pointer;
  }
  .bf-badge {
    flex: none;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 700;
    color: var(--muted);
    background: color-mix(in srgb, var(--muted) 14%, transparent);
  }
  .bf-badge[data-status="A"] {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 14%, transparent);
  }
  .bf-badge[data-status="M"] {
    color: var(--warning);
    background: color-mix(in srgb, var(--warning) 15%, transparent);
  }
  .bf-badge[data-status="D"] {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 14%, transparent);
  }
  .bf-badge[data-status="R"],
  .bf-badge[data-status="C"] {
    color: var(--accent2);
    background: color-mix(in srgb, var(--accent2) 14%, transparent);
  }
  .bf-badge[data-status="T"] {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .bf-path {
    flex: 1;
    min-width: 0;
    font-family: var(--mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bf-dir {
    color: var(--muted);
  }
  .bf-base {
    color: var(--text);
  }
  .bf-status {
    flex: none;
    font-size: 11px;
  }
  .bf-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 120px;
    font-size: 12px;
    text-align: center;
  }
  .bf-empty {
    flex-direction: column;
    color: var(--muted);
    padding: 22px;
  }
  .bf-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px;
    border-radius: var(--r-panel);
    border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
    background: color-mix(in srgb, var(--danger) 9%, transparent);
    color: var(--text);
    font-size: 12px;
  }
  .bf-truncated {
    margin-top: 8px;
    font-size: 11px;
    color: var(--warning);
  }
  .bf-foot-count {
    margin-right: auto;
    font-size: 12px;
  }
</style>
