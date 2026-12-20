<script lang="ts">
  import { portrait } from "../../tama/portrait";
  import { detailCtrl, type TreeDir } from "./detail.svelte.ts";
  import { DIFF_ONLY_WINDOW } from "../../ipc/env";
  import * as bridge from "../../legacy/bridge";
  import BinaryDiffPreview from "../diffpreview/BinaryDiffPreview.svelte";
  import { resolver } from "../resolver/resolver.svelte.ts";
  import { dashboardCtrl } from "../dashboard/dashboard.svelte.ts";
  import { settingsCtrl } from "../settings/settings.svelte.ts";
  import { t, locale } from "@/i18n/i18n.svelte.ts";
  import { foldRange } from "@/legacy/folds.ts";
  import { fade } from "svelte/transition";
  import Folder from "@lucide/svelte/icons/folder";
  import ChevronsDownUp from "@lucide/svelte/icons/chevrons-down-up";
  import ChevronsUpDown from "@lucide/svelte/icons/chevrons-up-down";
  import Eye from "@lucide/svelte/icons/eye";
  import History from "@lucide/svelte/icons/history";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import AppWindow from "@lucide/svelte/icons/app-window";
  import Splitter from "../detailpanel/Splitter.svelte";
  import TabStrip from "../detailpanel/TabStrip.svelte";
  import { detailPanelCtrl, COMMIT_VIEW_TABS, CHANGES_SPLIT, DIFFX_SPLIT } from "../detailpanel/detailpanel.svelte.ts";

  // Matches TamaMascot's own `this.reduced` check (src/legacy/main.ts) —
  // Svelte's transition: directives don't honor prefers-reduced-motion on
  // their own (they animate via inline styles, not CSS the reduced-motion
  // media query in index.html can override), so this needs its own check.
  const REDUCE_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // BUG FIX: #diffview is a static element (only its CHILDREN are swapped by
  // the {#if diffLoading}/{#each diffRows} below) — switching to a different
  // file within the SAME commit reuses that same DOM node, so the browser
  // keeps whatever scrollLeft/scrollTop it already had from the PREVIOUS
  // file's diff. A long line you'd scrolled right to read, or a long diff
  // you'd scrolled down into, then silently carried over onto the next
  // file's diff too — hiding its line-number/mark columns and its own
  // topmost rows behind the stale offset, reading as truncated/missing
  // content rather than "just scrolled". (Switching COMMITS doesn't have
  // this problem: the whole block above is wrapped in {#key c.sha}, which
  // destroys and recreates #diffview from scratch on every commit change —
  // this effect only needed for the same-commit, different-file case.)
  let diffviewEl = $state<HTMLDivElement | undefined>(undefined);
  $effect(() => {
    detailCtrl.selectedFile;
    if (diffviewEl) {
      diffviewEl.scrollLeft = 0;
      diffviewEl.scrollTop = 0;
    }
  });

  // Second copy of the same reset, for the expanded-diff modal's own
  // .diffview instance (see the expand button in .diff-file-h below) — a
  // separate DOM node with its own independent scrollLeft/scrollTop, so it
  // needs its own bind:this/effect pair rather than sharing diffviewEl's.
  let diffviewExpandedEl = $state<HTMLDivElement | undefined>(undefined);
  $effect(() => {
    detailCtrl.selectedFile;
    if (diffviewExpandedEl) {
      diffviewExpandedEl.scrollLeft = 0;
      diffviewExpandedEl.scrollTop = 0;
    }
  });

  // Escape-closes-the-expanded-diff-modal handling moved to DetailPanel.svelte
  // (the #detail slot's permanently-mounted owner) — this component can now
  // be unmounted (working tree selected) while `detailCtrl.diffExpanded`
  // stays true, so the listener needs a lifetime that outlives this
  // component's own, not this component's own <svelte:window>.

  // Resizable file-tree panel in the expanded-diff modal. The diff pane is
  // white-space:pre (horizontal scroll, no wrap — see .diff-line), so resizing
  // only changes container widths, never reflows/re-highlights the diff text —
  // cheap enough to update live on every pointermove. Sizing, clamping and
  // persistence now live in Splitter.svelte; this is just the bound value,
  // seeded from the same DIFFX_SPLIT the Splitter below is bounded by.
  let diffxTreeW = $state(DIFFX_SPLIT.defaultSize);

  // The "changes" tab's own file-list/diff Splitter — a separate pane from
  // the expanded-diff modal's diffxTreeW above, with its own per-axis
  // min/max/default/storageKey (see CHANGES_SPLIT's doc comment). Seeded from
  // whichever axis is current; Splitter.svelte overwrites this from storage
  // on mount, and the {#key detailPanelCtrl.changesSplitAxis} wrapper below
  // remounts it (re-seeding from the OTHER axis's own storage) whenever the
  // placement changes live, rather than carrying one axis's pixel value over
  // as the other's.
  let filesSize = $state(CHANGES_SPLIT[detailPanelCtrl.changesSplitAxis].defaultSize);
</script>

{#if detailCtrl.hero}
  <div class="tama-hero">
    <canvas class="tama-figure" use:portrait width="390" height="500" role="slider"
      aria-label="Tama 3D" aria-valuemin="-180" aria-valuemax="180" aria-valuenow="-8"></canvas>
    <img class="tama-hero-img" src={settingsCtrl.tamaSkinPluginId ? bridge.TAMA_IMG.hero : undefined} alt={detailCtrl.hero.kind === "empty" ? "Tama" : t("detail.hero_alt")} />
    {#if detailCtrl.hero.kind === "loaded"}
      {#if settingsCtrl.tamaEnabled}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        <div class="hero-bubble">{@html t("detail.hero_bubble_loaded")}</div>
      {:else}
        <div class="hero-bubble">{t("detail.hero_bubble_loaded_plain")}</div>
      {/if}
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      <div class="hero-stat">{@html t("detail.hero_stat", { n: detailCtrl.hero.n.toLocaleString(), ms: detailCtrl.hero.ms.toFixed(0) })}</div>
      <div class="hero-hint">{t("detail.hero_hint_loaded")}</div>
    {:else}
      {#if settingsCtrl.tamaEnabled}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        <div class="hero-bubble">{@html t("detail.hero_bubble_empty")}</div>
      {:else}
        <div class="hero-bubble">{t("detail.hero_bubble_empty_plain")}</div>
      {/if}
      <div style="margin-top:2px;display:flex;align-items:center;gap:8px;justify-content:center">
        <!-- Single entry point (was two: a direct native-picker button plus a
             separate "Repositories…" dashboard button) — both behaviors now
             live inside the ONE dashboard modal (recent/tracked repos list +
             its own "+ Add repository…" native picker), so there's one
             consistent "open a repository" action everywhere it's offered,
             not a picker-vs-modal split depending on which button you click.
             See dashboard.svelte.ts's addRepository() for why picking a
             brand-new folder from inside the modal still opens it
             immediately when reached from here (no repo open yet). -->
        <button class="btn" id="openRepoBtn" onclick={() => dashboardCtrl.show()}><Folder class="ico" size={14} aria-hidden="true" /> {t("detail.open_repo")}</button>
      </div>
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      <div class="hero-hint">{@html t("detail.hero_hint_open")}</div>
    {/if}
  </div>
{:else if detailCtrl.commit}
  {@const c = detailCtrl.commit}
  {@const gpg = detailCtrl.gpgBadge}
  {@const cont = detailCtrl.containment}
  {@const cov = detailCtrl.coverage}
  <!-- The commit view's two tabs: the message and the diff stop
       competing for the same room, each getting the panel's full width in
       its own tab — including in the right-hand column, the default, where
       six sections used to stack in a 344px width. Outside {#key c.sha} so
       switching commits doesn't refade/rebuild the tab strip itself, only
       the content beneath it. -->
  <TabStrip tabs={COMMIT_VIEW_TABS} active={detailPanelCtrl.commitTab} onselect={(id) => detailPanelCtrl.select("commit", id)} />
  <!-- Keyed on sha so switching commits re-mounts (and fades) this wrapper
       instead of every field just snapping to new values in place — a
       plain DOM/opacity transition, no canvas involvement. Scoped to the
       outer wrapper only (not per-diff-line): this island can render a
       large file tree/diff, so re-triggering a transition per-line would
       be wasteful, not just unnecessary. -->
  <!-- .d-viewport is a single-cell grid, and it is what makes the fade a
       CROSSFADE instead of a shuffle. `transition:` is bidirectional: while
       the outgoing .d-view fades out it still occupies space, so in the flex
       column this used to be, the incoming one was laid out BELOW it. Both
       were squeezed to half height for 120ms and then the new one snapped to
       the top — measured at a 642px panel: old at y=78, new rendered at
       y=399, then jumping back to y=78. That read as the panel flashing on
       every commit switch. Overlapping them in one grid cell means neither
       moves; only their opacity changes. -->
  <div class="d-viewport">
  {#key c.sha}
  <!-- .d-view (index.html): takes whatever height the tab strip leaves —
       .d-viewport's single row is sized to exactly that. Without a class here
       the panel's height would stop at this wrapper — it sits between .detail
       and .d-split, so a taller panel would never reach the diff. -->
  <div class="d-view" transition:fade={{ duration: REDUCE_MOTION ? 0 : 120 }}>
  {#if detailPanelCtrl.commitTab === "commit"}
  <section>
    <div class="d-subject">{c.subject}</div>
    <div class="d-body" id="dBody" class:clamped={detailCtrl.bodyLong && !detailCtrl.bodyExpanded}>
      {#if detailCtrl.bodyText === "loading…"}
        <span class="mut">{t("detail.loading")}</span>
      {:else}
        {detailCtrl.bodyText}
      {/if}
    </div>
    {#if detailCtrl.bodyLong}
      <button class="d-body-toggle" onclick={() => detailCtrl.toggleBody()}>
        {detailCtrl.bodyExpanded ? t("detail.show_less") : t("detail.show_more")}
      </button>
    {/if}
    <div class="id-strip">
      <span
        class="hash"
        id="hashCopy"
        title={t("detail.click_to_copy")}
        role="button"
        tabindex="0"
        onclick={() => detailCtrl.copySha()}
        onkeydown={(e) => (e.key === "Enter" || e.key === " ") && detailCtrl.copySha()}
        >{detailCtrl.copied ? t("detail.copied") : c.sha}</span
      >
      <span class="gpg {gpg[0]}" title={gpg[2] || undefined}>{gpg[1]}</span>
      <span class="mut mono" style="font-size:11px">{t("detail.row_of", { row: c.row.toLocaleString(), total: (bridge.G?.N ?? 0).toLocaleString() })}</span>
    </div>
    <button
      class="btn ghost"
      id="revertCommitBtn"
      style="margin-top:8px"
      disabled={detailCtrl.revertDisabled}
      title={c.merge ? t("detail.cant_revert_merge") : undefined}
      onclick={() => detailCtrl.revertCommit()}
      >{#if resolver.busy}<span class="spinner"></span>{/if}&#8617; {t("detail.revert_commit")}</button
    >
  </section>
  <section>
    <div class="who-split">
      <div class="who" class:differ={c.differ}><h4>{t("detail.author")}</h4><div class="nm">{c.an.n}</div><div class="em">{c.an.e}</div><div class="dt mono">{c.an.d}</div><div class="dt-abs mono">{c.an.abs}</div></div>
      <div class="who" class:differ={c.differ}><h4>{t("detail.committer")}</h4><div class="nm">{c.cm.n}</div><div class="em">{c.cm.e}</div><div class="dt mono">{c.cm.d}</div><div class="dt-abs mono">{c.cm.abs}</div></div>
    </div>
    {#if c.differ}
      <div class="mut" style="font-size:11px;margin-top:6px">{t("detail.author_ne_committer")}</div>
    {/if}
  </section>
  <section>
    <h4 class="d-lab">{t("detail.refs_pointing_here")}</h4>
    <div class="refs-here">
      {#if c.refs.length}
        {#each c.refs as r}<span class="row-chip {r.t}">{r.n}</span>{/each}
      {:else}
        <span class="mut">{t("detail.no_refs")}</span>
      {/if}
    </div>
    {#if cov}
      <div class="covered">
        <span class="ck"></span>
        <div>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html t("detail.covered", { ago: cov.ago })}
        </div>
      </div>
    {/if}
  </section>
  <!-- Where this commit is. "Not on main" with no copy is the answer to "did
       this fix make it into my branch?"; the copy line catches the cherry-pick
       that would otherwise look like a no. -->
  <section>
    <h4 class="d-lab">{t("detail.contain_title")}</h4>
    {#if !cont}
      <div class="mut"><span class="spinner"></span> {t("detail.contain_checking")}</div>
    {:else if cont.error}
      <div class="mut">{cont.error}</div>
    {:else if cont.data}
      {@const d = cont.data}
      <div class="contain-head" class:on={d.onHead}>
        {#if d.onHead}
          {d.head ? t("detail.contain_on", { head: d.head }) : t("detail.contain_on_detached")}
        {:else}
          {d.head ? t("detail.contain_off", { head: d.head }) : t("detail.contain_off_detached")}
        {/if}
      </div>
      {#if d.equivalent}
        {@const eq = d.equivalent}
        <div class="contain-copy">
          {eq.how === "trailer" ? t("detail.contain_copy_picked") : t("detail.contain_copy_patch")}
          <button class="linkish mono" title={eq.subject} onclick={() => detailCtrl.goToEquivalent()}>{eq.sha.slice(0, 7)}</button>
          <span class="mut contain-subj">{eq.subject}</span>
        </div>
      {:else if !d.onHead && d.scanCapped}
        <div class="mut contain-note">{t("detail.contain_scan_capped")}</div>
      {:else if !d.onHead && d.patchSkipped}
        <div class="mut contain-note">{t("detail.contain_patch_skipped")}</div>
      {/if}
      <div class="refs-here contain-refs">
        {#if d.refs.length}
          {#each d.refs as r (r.kind + r.name)}<span class="row-chip {r.kind === 'tag' ? 'tag' : r.kind === 'remote' ? 'remote' : 'head'}">{r.name}</span>{/each}
          {#if d.totalRefs > d.refs.length}<span class="mut">{t("detail.contain_more", { n: d.totalRefs - d.refs.length })}</span>{/if}
        {:else}
          <span class="mut">{t("detail.contain_no_refs")}</span>
        {/if}
      </div>
    {/if}
  </section>
  {:else}
  <!-- The "changes" tab: a file list beside its diff (index.html's .d-split
       rules). The axis is the only thing the placement changes — CHANGES_SPLIT
       and detailPanelCtrl.changesSplitAxis (detailpanel.svelte.ts) are the
       single source of truth both this tab and the working tree's own (Task
       8) read, rather than each declaring its own copy. Keyed on the axis so
       a live placement switch re-mounts the Splitter and re-seeds `filesSize`
       from THAT axis's own storage key, instead of carrying one axis's pixel
       value over as the other's. -->
  {#key detailPanelCtrl.changesSplitAxis}
  <div class="d-split">
    <div
      class="d-split-files"
      style={detailPanelCtrl.changesSplitAxis === "x" ? `width:${filesSize}px` : `height:${filesSize}px`}
    >
      <section>
        <div class="d-lab-row">
          <h4 class="d-lab" style="margin:0">{t("detail.changes")}</h4>
          {@render treeCtl()}
        </div>
        <div class="diffstat" id="diffstat">
          {#if detailCtrl.diffLoading}
            <span class="mut mono" style="font-size:11px"><span class="spinner"></span> {t("detail.loading_diff")}</span>
          {:else if detailCtrl.diffstat}
            {@const s = detailCtrl.diffstat}
            <span class="nums"><span class="add">+{s.add}</span> <span class="del">&minus;{s.del}</span></span>
            <div class="stat-bar">
              <i class="a" style="width:{Math.round((100 * s.add) / ((s.add + s.del) || 1))}%"></i>
              <i class="d" style="width:{Math.round((100 * s.del) / ((s.add + s.del) || 1))}%"></i>
            </div>
            <span class="mut mono" style="font-size:11px">{s.files} {s.files === 1 ? t("detail.file") : t("detail.files_plural")}{s.truncated ? t("detail.capped_suffix") : ""}</span>
          {/if}
        </div>
        <div class="tree" id="tree" data-vimnav-list>
          {#if detailCtrl.treeLoading}
            <div class="mut" style="padding:6px 4px"><span class="spinner"></span> {t("detail.loading_files")}</div>
          {:else if !detailCtrl.tree.files.length && !Object.keys(detailCtrl.tree.dirs).length}
            <div class="mut" style="padding:6px 4px">{t("detail.no_file_changes")}</div>
          {:else}
            {@render dirNode(detailCtrl.tree)}
          {/if}
        </div>
      </section>
    </div>
    <Splitter
      axis={detailPanelCtrl.changesSplitAxis}
      bind:size={filesSize}
      min={CHANGES_SPLIT[detailPanelCtrl.changesSplitAxis].min}
      max={CHANGES_SPLIT[detailPanelCtrl.changesSplitAxis].max}
      defaultSize={CHANGES_SPLIT[detailPanelCtrl.changesSplitAxis].defaultSize}
      label={t("detail.resize_file_list")}
      storageKey={CHANGES_SPLIT[detailPanelCtrl.changesSplitAxis].storageKey}
    />
    <div class="d-split-diff">
      <section>
        <h4 class="d-lab">{t("detail.diff")}</h4>
        <!-- A scrollable region takes tabindex="0" ON PURPOSE: WAI-ARIA APG says a
             region the user must scroll has to be keyboard-reachable, and on macOS
             WebKit a bare overflow:auto div is not focusable at all — which left a
             long diff unreadable without a pointer. The linter rule does not know
             about that exception. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="diffview" id="diffview" bind:this={diffviewEl} tabindex="0" role="region" aria-label={t("detail.diff_region")}>
          {#if detailCtrl.diffLoading}
            <div class="diff-file-h mut"><span class="spinner"></span> {t("detail.loading_diff")}</div>
          {:else}
            <div class="diff-file-h">
              <span class="diff-file-h-name">{detailCtrl.diffHeader}</span>
              <button class="wd-act" title={t("detail.expand_diff")} aria-label={t("detail.expand_diff_aria")} onclick={() => detailCtrl.expandOrPopOutDiff()}>
                <Maximize2 class="ico" size={13} aria-hidden="true" />
              </button>
            </div>
            <div class="diff-rows">{@render diffLineRows()}</div>
          {/if}
        </div>
      </section>
    </div>
  </div>
  {/key}
  {/if}
  </div>
  {/key}
  </div>

  <!-- Full-page diff popup — same detailCtrl.diffHeader/diffRows/tree the
       embedded .diffview above renders, just laid out at near-fullscreen
       size (see .modal.diffx's own doc comment in index.html) so a real
       changeset isn't stuck reading through .diffview's cramped 320px cap. -->
  <div class="scrim" class:on={detailCtrl.diffExpanded}>
    <div class="modal diffx">
      <div class="modal-head">
        <div class="diffx-head-main">
          <h3>{c.subject}</h3>
          <p>commit <span class="mono">{c.sha.slice(0, 7)}</span></p>
        </div>
        <!-- A diff-only window IS already the pop-out target — offering to pop
             out again would just spawn another copy of itself. -->
        {#if !DIFF_ONLY_WINDOW}
        <button
          class="wd-act"
          title={t("detail.pop_out_diff")}
          aria-label={t("detail.pop_out_diff_aria")}
          onclick={() => detailCtrl.popOutDiffAndClose()}
        >
          <AppWindow class="ico" size={14} aria-hidden="true" />
        </button>
        {/if}
      </div>
      <div class="modal-body diffx-body">
        <div class="diffx-files" style="width:{diffxTreeW}px">
          <div class="diffx-files-head">
            <span class="d-lab" style="margin:0">{t("detail.files_label")}</span>
            {@render treeCtl()}
          </div>
          <div class="diffx-files-scroll tree" data-vimnav-list>
            {#if detailCtrl.treeLoading}
              <div class="mut" style="padding:6px 4px"><span class="spinner"></span> {t("detail.loading_files")}</div>
            {:else if !detailCtrl.tree.files.length && !Object.keys(detailCtrl.tree.dirs).length}
              <div class="mut" style="padding:6px 4px">{t("detail.no_file_changes")}</div>
            {:else}
              {@render dirNode(detailCtrl.tree)}
            {/if}
          </div>
        </div>
        <Splitter
          axis="x"
          bind:size={diffxTreeW}
          min={DIFFX_SPLIT.min}
          max={DIFFX_SPLIT.max}
          defaultSize={DIFFX_SPLIT.defaultSize}
          label={t("detail.resize_file_list")}
          storageKey={DIFFX_SPLIT.storageKey}
        />
        <!-- A scrollable region takes tabindex="0" ON PURPOSE: WAI-ARIA APG says a
             region the user must scroll has to be keyboard-reachable, and on macOS
             WebKit a bare overflow:auto div is not focusable at all — which left a
             long diff unreadable without a pointer. The linter rule does not know
             about that exception. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="diffview diffx-diff" bind:this={diffviewExpandedEl} tabindex="0" role="region" aria-label={t("detail.diff_region")}>
          {#if detailCtrl.diffLoading}
            <div class="diff-file-h mut"><span class="spinner"></span> {t("detail.loading_diff")}</div>
          {:else}
            <div class="diff-file-h"><span class="diff-file-h-name">{detailCtrl.diffHeader}</span></div>
            <div class="diff-rows">{@render diffLineRows()}</div>
          {/if}
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" onclick={() => detailCtrl.collapseDiff()}>{t("common.close")}</button>
      </div>
    </div>
  </div>
{:else if detailCtrl.fold}
  <!-- A focus-mode fold row: a run of commits, not one. Only a summary and
       the way in — none of the commit view's actions apply to it. -->
  {@const f = detailCtrl.fold}
  {@const range = foldRange(f, locale())}
  <section>
    <div class="d-subject">{t("detail.fold_title", { n: f.count.toLocaleString() })}</div>
    <div class="mut mono" style="font-size:11px">{t("detail.fold_range", range)}</div>
    <div class="mut" style="margin-top:8px">{t("detail.fold_hint")}</div>
    <button class="btn" style="margin-top:10px" onclick={() => detailCtrl.expandShownFold()}>{t("detail.fold_expand")}</button>
  </section>
{/if}

{#snippet diffLineRows()}
  {#each detailCtrl.diffRows as row}
    {#if row.kind === "hunk"}
      <div class="diff-line hunk"><span class="ln"></span><span class="mk"></span><code>{row.text}</code></div>
    {:else if row.kind === "note"}
      <div class="diff-line"><span class="ln"></span><span class="mk"></span><code class="mut">{row.text}</code></div>
    {:else if row.kind === "preview"}
      <BinaryDiffPreview
        repo={row.repo}
        path={row.path}
        oldPath={row.oldPath}
        newRev={row.newRev}
        oldRev={row.oldRev}
        externalStaged={false}
        externalFromRev={row.oldRev}
        externalToRev={row.newRev}
      />
    {:else}
      <div class="diff-line {row.cls}"><span class="ln">{row.ln}</span><span class="mk">{row.mk}</span><code>{@html row.html}</code></div>
    {/if}
  {/each}
{/snippet}

{#snippet treeCtl()}
  {#if detailCtrl.treeHasDirs}
    <span class="tree-ctl">
      <button class="wd-act" title={t("detail.collapse_all_folders")} aria-label={t("detail.collapse_all_folders")} onclick={() => detailCtrl.collapseAllDirs()}>
        <ChevronsDownUp class="ico" size={14} aria-hidden="true" />
      </button>
      <button class="wd-act" title={t("detail.expand_all_folders")} aria-label={t("detail.expand_all_folders")} onclick={() => detailCtrl.expandAllDirs()}>
        <ChevronsUpDown class="ico" size={14} aria-hidden="true" />
      </button>
    </span>
  {/if}
{/snippet}

{#snippet dirNode(node: TreeDir)}
  {#each Object.entries(node.dirs) as [name, child] (child.path)}
    <details
      class="dir"
      open={!detailCtrl.isDirCollapsed(child.path)}
      ontoggle={(e) => detailCtrl.setDirOpen(child.path, (e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary
        title={child.path}
        oncontextmenu={(e) => {
          e.preventDefault();
          detailCtrl.openDirMenu(child.path, e.clientX, e.clientY);
        }}><span class="tw">&#9656;</span><Folder class="ico" size={13} aria-hidden="true" /> {name}</summary>
      <div class="indent">{@render dirNode(child)}</div>
    </details>
  {/each}
  {#each node.files as f}
    <div
      class="file"
      class:active={f.p === detailCtrl.selectedFile}
      title={f.p}
      onclick={() => detailCtrl.selectFile(f.p)}
      role="button"
      tabindex="0"
      onkeydown={(e) => (e.key === "Enter" || e.key === " ") && detailCtrl.selectFile(f.p)}
      oncontextmenu={(e) => {
        e.preventDefault();
        // Select first: the menu's actions all read as "…this file", and a
        // menu acting on a row that isn't the highlighted one is the kind of
        // mismatch that gets reported as data loss.
        detailCtrl.selectFile(f.p);
        detailCtrl.openFileMenu(f, e.clientX, e.clientY);
      }}
    >
      <span class="st {f.st === 'A' ? 'A' : f.st === 'D' ? 'D' : 'M'}">{f.st}</span>
      <span class="fname">{f.name}</span>
      <span class="badge"><span class="add">+{f.add}</span> <span class="del">&minus;{f.del}</span></span>
      {#if detailCtrl.resolvingDeletedFileFor === f.p}
        <span class="spinner"></span>
      {:else}
        <button
          class="wd-act"
          title={t("detail.blame")}
          aria-label={t("detail.blame_file", { path: f.p })}
          onclick={(e) => {
            e.stopPropagation();
            detailCtrl.blameFile(f);
          }}><Eye class="ico" size={14} aria-hidden="true" /></button
        >
        <button
          class="wd-act"
          title={t("detail.history")}
          aria-label={t("detail.history_file", { path: f.p })}
          onclick={(e) => {
            e.stopPropagation();
            detailCtrl.historyFile(f);
          }}><History class="ico" size={14} aria-hidden="true" /></button
        >
      {/if}
      <button
        class="wd-act"
        title={t("detail.open_external_diff")}
        aria-label={t("detail.open_external_diff_for", { path: f.p })}
        onclick={(e) => {
          e.stopPropagation();
          detailCtrl.openExternalDiff(f);
        }}><ExternalLink class="ico" size={14} aria-hidden="true" /></button
      >
    </div>
  {/each}
{/snippet}
