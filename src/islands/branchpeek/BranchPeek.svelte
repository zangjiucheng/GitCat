<script lang="ts">
  // Read-only branch file browser + preview. Opened from a branch's context
  // menu; the list comes from that branch's git tree, not the checkout. The
  // controller owns all fetching (src-tauri/src/branch_peek.rs) and the temp
  // copy used by "Open externally".
  import { branchPeekCtrl } from "./branchpeek.svelte.ts";
  import { t } from "@/i18n/i18n.svelte.ts";
  import * as bridge from "../../legacy/bridge";
  import { formatBytes } from "../diffpreview/preview-kind";
  import Eye from "@lucide/svelte/icons/eye";
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import Search from "@lucide/svelte/icons/search";
  import FileText from "@lucide/svelte/icons/file-text";
  import FileIcon from "@lucide/svelte/icons/file";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Copy from "@lucide/svelte/icons/copy";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import X from "@lucide/svelte/icons/x";

  const MAX_LINES = 2000;

  const ctrl = branchPeekCtrl;
  let searchEl: HTMLInputElement | undefined = $state();

  const preview = $derived(ctrl.preview);
  const lines = $derived(preview.kind === "text" ? preview.text.split("\n") : []);
  const shownLines = $derived(lines.length > MAX_LINES ? lines.slice(0, MAX_LINES) : lines);
  const lang = $derived(ctrl.selected ? bridge.resolveLang(ctrl.selected) : "generic");
  const fileCount = $derived(ctrl.filtered.length);

  // Focus the filter as soon as the picker opens; the branch list is usually
  // long enough that typing is faster than scrolling.
  $effect(() => {
    if (!ctrl.open) return;
    queueMicrotask(() => searchEl?.focus());
  });

  function onKey(e: KeyboardEvent) {
    if (!ctrl.open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      ctrl.close();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

{#if ctrl.open}
  <div class="scrim on" role="presentation" onpointerdown={(e) => { if (e.target === e.currentTarget) ctrl.close(); }}>
    <div class="modal branchpeek" role="dialog" aria-modal="true" aria-labelledby="bp-title">
      <div class="modal-head">
        <div class="bp-glyph"><Eye size={18} aria-hidden="true" /></div>
        <div class="bp-head-main">
          <h3 id="bp-title">{t("branchpeek.title")}</h3>
          <p>
            <GitBranch size={12} aria-hidden="true" />
            <span class="mono bp-branch">{ctrl.source}</span>
            {#if ctrl.sha}<span class="mut bp-sha">@ {ctrl.sha.slice(0, 7)}</span>{/if}
            <span class="bp-dot">·</span>{t("branchpeek.subtitle")}
          </p>
        </div>
        <button class="btn ghost bp-project" onclick={() => ctrl.openAsProject()} disabled={ctrl.projectBusy}>
          {#if ctrl.projectBusy}<span class="spinner"></span>{:else}<FolderOpen size={14} aria-hidden="true" />{/if}
          {t("branchpeek.open_as_project")}
        </button>
        <button class="cp-x" onclick={() => ctrl.close()} aria-label={t("common.close")}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div class="modal-body bp-body">
        <aside class="bp-side">
          <div class="bp-search">
            <Search size={14} aria-hidden="true" />
            <input bind:this={searchEl} bind:value={ctrl.query} placeholder={t("branchpeek.search_ph")} spellcheck="false" />
          </div>
          <div class="bp-meta">
            <span>{t("branchpeek.files_count", { n: fileCount })}</span>
            {#if ctrl.truncated}<span class="bp-warn">{t("branchpeek.truncated_list")}</span>{/if}
          </div>

          {#if ctrl.treeLoading}
            <div class="bp-side-state"><span class="spinner"></span> {t("branchpeek.loading")}</div>
          {:else if ctrl.treeError}
            <div class="bp-side-state bp-error">
              <p>{ctrl.treeError}</p>
              <button class="btn ghost" onclick={() => ctrl.retry()}>{t("branchpeek.retry")}</button>
            </div>
          {:else if ctrl.files.length === 0}
            <div class="bp-side-state">{t("branchpeek.empty")}</div>
          {:else if fileCount === 0}
            <div class="bp-side-state">{t("branchpeek.no_match")}</div>
          {:else}
            <div class="bp-list" role="listbox" aria-label={t("branchpeek.list_aria")}>
              {#each ctrl.filtered as file (file.path)}
                <button
                  class="bp-item"
                  class:active={file.path === ctrl.selected}
                  role="option"
                  aria-selected={file.path === ctrl.selected}
                  onclick={() => ctrl.select(file.path)}
                >
                  <FileText size={14} aria-hidden="true" />
                  <span class="bp-path">{file.path}</span>
                </button>
              {/each}
            </div>
          {/if}
        </aside>

        <section class="bp-main">
          {#if !ctrl.selected}
            <div class="bp-placeholder">
              <Eye size={30} aria-hidden="true" />
              <p>{t("branchpeek.select_hint")}</p>
            </div>
          {:else if preview.kind === "loading"}
            <div class="bp-placeholder"><span class="spinner"></span> {t("preview.loading")}</div>
          {:else if preview.kind === "error"}
            <div class="bp-placeholder bp-error">
              <p>{preview.message}</p>
              <button class="btn ghost" onclick={() => ctrl.select(ctrl.selected as string)}>{t("branchpeek.retry")}</button>
            </div>
          {:else}
            <div class="bp-pv-head">
              <div class="bp-pv-title mono" title={ctrl.selected}>{ctrl.selected}</div>
              <div class="bp-pv-actions">
                {#if preview.kind === "text" || preview.kind === "image" || preview.kind === "binary"}
                  <span class="mut bp-size">{formatBytes(preview.size)}</span>
                {/if}
                <button class="btn ghost" onclick={() => ctrl.openExternal()} disabled={ctrl.externalBusy}>
                  {#if ctrl.externalBusy}<span class="spinner"></span>{:else}<ExternalLink size={14} aria-hidden="true" />{/if}
                  {ctrl.externalBusy ? t("branchpeek.opening") : t("branchpeek.open_external")}
                </button>
              </div>
            </div>

            {#if preview.kind === "text"}
              <div class="bp-code">
                {#each shownLines as line, i}
                  <div class="bp-line">
                    <span class="bp-ln">{i + 1}</span>
                    <code>{@html bridge.highlight(line, lang)}</code>
                  </div>
                {/each}
              </div>
              {#if preview.truncated || lines.length > MAX_LINES}
                <div class="bp-note">
                  {#if lines.length > MAX_LINES}
                    {t("branchpeek.lines_truncated", { n: MAX_LINES })}
                  {:else}
                    {t("branchpeek.truncated", { size: formatBytes(preview.size) })}
                  {/if}
                </div>
              {/if}
            {:else if preview.kind === "image"}
              <div class="bp-media">
                <img src={preview.uri} alt={ctrl.selected} />
              </div>
            {:else if preview.kind === "pdf"}
              <div class="bp-pdfnav">
                <button class="bp-pagebtn" disabled={preview.page <= 1} onclick={() => ctrl.setPage(preview.page - 1)} aria-label={t("preview.pdf_prev")}>
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>
                <span class="mut">{t("preview.pdf_page", { n: preview.page, total: preview.pageCount })}</span>
                <button class="bp-pagebtn" disabled={preview.page >= preview.pageCount} onclick={() => ctrl.setPage(preview.page + 1)} aria-label={t("preview.pdf_next")}>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
              <div class="bp-media">
                <img src={preview.uri} alt={ctrl.selected} />
              </div>
            {:else if preview.kind === "binary"}
              <div class="bp-placeholder">
                <FileIcon size={30} aria-hidden="true" />
                <p>{t("branchpeek.binary")}</p>
              </div>
            {/if}
          {/if}

          {#if ctrl.tempPath}
            <div class="bp-temp">
              <span class="bp-temp-label">{t("branchpeek.temp_label")}</span>
              <code>{ctrl.tempPath}</code>
              <button class="bp-copy" onclick={() => ctrl.copyTempPath()} title={t("branchpeek.copy_path")} aria-label={t("branchpeek.copy_path")}>
                <Copy size={13} aria-hidden="true" />
              </button>
            </div>
          {/if}
        </section>
      </div>

      <div class="modal-foot">
        <span class="bp-readonly"><Eye size={13} aria-hidden="true" /> {t("branchpeek.read_only")}</span>
        <button class="btn ghost" onclick={() => ctrl.close()}>{t("common.close")}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .modal.branchpeek {
    width: min(1080px, 96vw);
    height: min(760px, 88vh);
    display: flex;
    flex-direction: column;
  }
  .modal.branchpeek .modal-head {
    background: color-mix(in srgb, var(--accent) 9%, var(--panel));
    flex: none;
  }
  .bp-glyph {
    width: 34px;
    height: 34px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 10px;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .bp-head-main {
    min-width: 0;
    flex: 1;
  }
  .bp-head-main h3 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bp-branch {
    font-size: 13px;
    color: var(--accent);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bp-head-main p {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .bp-sha {
    font-family: var(--mono);
  }
  .bp-dot {
    opacity: 0.5;
  }

  .bp-body {
    flex: 1;
    min-height: 0;
    padding: 0;
    display: flex;
    overflow: hidden;
  }
  .bp-side {
    flex: none;
    width: 320px;
    min-height: 0;
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
  }
  .bp-search {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 10px 10px 6px;
    padding: 6px 9px;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    background: var(--bg);
    color: var(--muted);
  }
  .bp-search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12px;
  }
  .bp-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 13px 7px;
    color: var(--muted);
    font-size: 11px;
  }
  .bp-warn {
    color: var(--warning);
  }
  .bp-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 6px 8px;
  }
  .bp-item {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    text-align: left;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .bp-item:hover {
    background: color-mix(in srgb, var(--accent) 9%, transparent);
  }
  .bp-item.active {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
  }
  .bp-item :global(svg) {
    flex: none;
    opacity: 0.65;
  }
  .bp-path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bp-side-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    flex: 1;
    padding: 18px;
    color: var(--muted);
    font-size: 12px;
    text-align: center;
  }
  .bp-side-state p {
    margin: 0;
  }
  .bp-error {
    color: var(--danger);
  }

  .bp-main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .bp-pv-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 12px;
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .bp-pv-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    color: var(--text);
  }
  .bp-pv-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: none;
  }
  .bp-size {
    font-size: 11px;
    white-space: nowrap;
  }
  .bp-code {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 8px 0 14px;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
  }
  .bp-line {
    display: flex;
    min-width: max-content;
    padding-right: 18px;
  }
  .bp-line:hover {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
  .bp-ln {
    flex: none;
    width: 48px;
    padding-right: 12px;
    text-align: right;
    color: var(--muted);
    opacity: 0.55;
    user-select: none;
  }
  .bp-line code {
    white-space: pre;
    font-family: inherit;
  }
  .bp-note {
    flex: none;
    padding: 7px 12px;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 11px;
    background: var(--panel);
  }
  .bp-media {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: grid;
    place-items: center;
    padding: 14px;
  }
  .bp-media img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 4px;
    background: #fff;
  }
  .bp-pdfnav {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 6px;
    border-bottom: 1px solid var(--border);
    flex: none;
    font-size: 11px;
  }
  .bp-pagebtn {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    cursor: pointer;
  }
  .bp-pagebtn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .bp-placeholder {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px;
    color: var(--muted);
    text-align: center;
    font-size: 12px;
  }
  .bp-placeholder p {
    margin: 0;
    max-width: 380px;
    line-height: 1.5;
  }
  .bp-placeholder :global(svg) {
    opacity: 0.4;
  }
  .bp-temp {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    border-top: 1px solid var(--border);
    background: var(--panel);
    font-size: 11px;
    color: var(--muted);
  }
  .bp-temp code {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text);
  }
  .bp-temp-label {
    flex: none;
    color: var(--accent);
    font-weight: 600;
  }
  .bp-copy {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: var(--elevated);
    color: var(--text);
    cursor: pointer;
  }
  .modal-foot {
    flex: none;
    align-items: center;
    justify-content: space-between;
  }
  .bp-readonly {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--muted);
    text-align: left;
  }

  @media (max-width: 760px) {
    .bp-side {
      width: 230px;
    }
    .bp-size {
      display: none;
    }
  }
</style>
