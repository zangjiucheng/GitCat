<script lang="ts">
  import { pushToCtrl } from "./pushto.svelte.ts";
  import { t } from "@/i18n/i18n.svelte.ts";

  let popEl: HTMLDivElement | undefined = $state();

  function onWindowPointerdown(e: PointerEvent) {
    if (!pushToCtrl.open) return;
    const target = e.target as Node | null;
    if (popEl && target && popEl.contains(target)) return;
    const trigger = document.getElementById("pushMenuBtn");
    if (trigger && target && trigger.contains(target)) return;
    pushToCtrl.close();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && pushToCtrl.open) {
      e.preventDefault();
      pushToCtrl.close();
    }
  }

  function onCustomKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      pushToCtrl.submitCustom();
    }
  }
</script>

<svelte:window onpointerdown={onWindowPointerdown} onkeydown={onWindowKeydown} />

{#if pushToCtrl.open}
  <div
    class="ref-pop cm-pop pf-pop"
    role="menu"
    bind:this={popEl}
    style="left:{pushToCtrl.x}px;top:{pushToCtrl.y}px"
  >
    <div class="cm-head">
      {#if pushToCtrl.currentBranch}
        <span>{t("pushto.head_branch", { branch: pushToCtrl.currentBranch })}</span>
      {:else}
        <span>{t("pushto.head_detached")}</span>
      {/if}
    </div>

    {#if pushToCtrl.remotes.length === 0}
      <div class="pf-empty mut">{t("pushto.no_remotes")}</div>
      <button role="menuitem" onclick={() => pushToCtrl.openManageRemotes()}>
        {t("pushto.manage_remotes")}
      </button>
    {:else if pushToCtrl.currentBranch}
      <div class="pf-list">
        {#each pushToCtrl.remotes as r (r.name)}
          <button
            class="pf-item"
            role="menuitem"
            onclick={() => pushToCtrl.pushTo(r.name, null)}
          >
            <span class="pf-name mono">{r.name}/{pushToCtrl.currentBranch}</span>
            {#if r.isUpstream}
              <span class="pf-badge">{t("pushto.upstream_badge")}</span>
            {/if}
          </button>
        {/each}
      </div>

      <div class="pf-sep"></div>
      <div class="pf-custom">
        <select
          class="nb-from pf-remote-sel"
          aria-label={t("pushto.remote_aria")}
          bind:value={pushToCtrl.customRemote}
        >
          {#each pushToCtrl.remoteNames as r (r)}
            <option value={r}>{r}</option>
          {/each}
        </select>
        <input
          class="nb-input pf-branch-inp"
          bind:value={pushToCtrl.customBranch}
          placeholder={t("pushto.custom_branch_ph", { branch: pushToCtrl.currentBranch })}
          spellcheck="false"
          autocomplete="off"
          onkeydown={onCustomKeydown}
        />
        <button
          class="pf-go"
          disabled={!pushToCtrl.customRemote.trim()}
          onclick={() => pushToCtrl.submitCustom()}
        >{t("pushto.custom_push")}</button>
      </div>
    {/if}
  </div>
{/if}
