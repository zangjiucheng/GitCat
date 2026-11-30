<script lang="ts">
  import { pullFromCtrl } from "./pullfrom.svelte.ts";
  import { t } from "@/i18n/i18n.svelte.ts";

  let popEl: HTMLDivElement | undefined = $state();
  let filterEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (pullFromCtrl.open) {
      requestAnimationFrame(() => filterEl?.focus());
    }
  });

  function onWindowPointerdown(e: PointerEvent) {
    if (!pullFromCtrl.open) return;
    const target = e.target as Node | null;
    if (popEl && target && popEl.contains(target)) return;
    // Let `#pullMenuBtn`'s own click handler toggle closed instead of closing
    // on pointerdown and immediately re-opening on click.
    const trigger = document.getElementById("pullMenuBtn");
    if (trigger && target && trigger.contains(target)) return;
    pullFromCtrl.close();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && pullFromCtrl.open) {
      e.preventDefault();
      pullFromCtrl.close();
    }
  }

  function onFilterKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      const first = pullFromCtrl.firstMatch;
      if (first) {
        e.preventDefault();
        pullFromCtrl.pullSource(first.remote, first.branch);
      }
    }
  }

  function onCustomKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      pullFromCtrl.submitCustom();
    }
  }
</script>

<svelte:window onpointerdown={onWindowPointerdown} onkeydown={onWindowKeydown} />

{#if pullFromCtrl.open}
  <div
    class="ref-pop cm-pop pf-pop"
    role="menu"
    bind:this={popEl}
    style="left:{pullFromCtrl.x}px;top:{pullFromCtrl.y}px"
  >
    <div class="cm-head">
      {#if pullFromCtrl.currentBranch}
        <span>{t("pullfrom.head_into", { branch: pullFromCtrl.currentBranch })}</span>
      {:else}
        <span>{t("pullfrom.head_detached")}</span>
      {/if}
    </div>

    {#if pullFromCtrl.currentUpstream}
      <button class="pf-item pf-upstream" role="menuitem" onclick={() => pullFromCtrl.pullUpstream()}>
        <span class="pf-name mono">{t("pullfrom.pull_upstream", { upstream: pullFromCtrl.currentUpstream })}</span>
        <span class="pf-badge">{t("pullfrom.upstream_badge")}</span>
      </button>
      <div class="pf-sep"></div>
    {/if}

    {#if pullFromCtrl.remoteNames.length === 0}
      <div class="pf-empty mut">{t("pullfrom.no_remotes")}</div>
      <button role="menuitem" onclick={() => pullFromCtrl.openManageRemotes()}>
        {t("pullfrom.manage_remotes")}
      </button>
    {:else}
      <div class="pf-filter">
        <input
          class="nb-input"
          bind:this={filterEl}
          bind:value={pullFromCtrl.query}
          placeholder={t("pullfrom.filter_ph")}
          spellcheck="false"
          autocomplete="off"
          onkeydown={onFilterKeydown}
        />
      </div>

      <div class="pf-list">
        {#if pullFromCtrl.groups.length === 0}
          <div class="pf-empty mut">
            {pullFromCtrl.query.trim() ? t("pullfrom.no_matches") : t("pullfrom.no_branches")}
          </div>
        {:else}
          {#each pullFromCtrl.groups as group (group.remote)}
            <div class="pf-group-label">{group.remote}</div>
            {#each group.items as item (item.fullName)}
              <button
                class="pf-item"
                role="menuitem"
                onclick={() => pullFromCtrl.pullSource(item.remote, item.branch)}
              >
                <span class="pf-name mono">{item.branch}</span>
                {#if item.isUpstream}
                  <span class="pf-badge">{t("pullfrom.upstream_badge")}</span>
                {/if}
              </button>
            {/each}
          {/each}
        {/if}
      </div>

      <div class="pf-sep"></div>
      <div class="pf-custom">
        <select
          class="nb-from pf-remote-sel"
          aria-label={t("pullfrom.remote_aria")}
          bind:value={pullFromCtrl.customRemote}
        >
          {#each pullFromCtrl.remoteNames as r (r)}
            <option value={r}>{r}</option>
          {/each}
        </select>
        <input
          class="nb-input pf-branch-inp"
          bind:value={pullFromCtrl.customBranch}
          placeholder={t("pullfrom.custom_branch_ph")}
          spellcheck="false"
          autocomplete="off"
          onkeydown={onCustomKeydown}
        />
        <button
          class="pf-go"
          disabled={!pullFromCtrl.customRemote.trim() || !pullFromCtrl.customBranch.trim()}
          onclick={() => pullFromCtrl.submitCustom()}
        >{t("pullfrom.custom_pull")}</button>
      </div>
    {/if}
  </div>
{/if}
