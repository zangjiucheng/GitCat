<script lang="ts">
  import { cmdkCtrl, shortSha, CMD_CAP } from "./cmdk.svelte.ts";
  import { isTextInputFocused } from "../vimnav/vimnav.svelte.ts";
  import { t } from "@/i18n/i18n.svelte.ts";

  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    if (!cmdkCtrl.open) return;
    const frame = requestAnimationFrame(() => {
      if (cmdkCtrl.open) inputEl?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  // Scroll the selected row into view whenever selection changes (arrow-key
  // nav or a pointer hover re-selecting a row) — mirrors the legacy
  // cmdSetSel's scrollIntoView call.
  $effect(() => {
    void cmdkCtrl.sel; // reactive dependency: re-run this effect when selection changes
    if (!listEl) return;
    const row = listEl.querySelector<HTMLElement>(".cmdk-row.on");
    row?.scrollIntoView({ block: "nearest" });
  });

  // @keymap-owns palette.toggle palette.slash
  function onWindowKeydown(e: KeyboardEvent) {
    // Escape can arrive before the focus frame, or after focus moved to the
    // palette's chrome. Closing must not depend on the input owning the key.
    if (e.key === "Escape" && cmdkCtrl.open) {
      e.preventDefault();
      cmdkCtrl.close();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
      // The terminal gets first claim on its own keys. xterm's helper textarea
      // lets keydown bubble to window and Terminal.svelte registers no
      // attachCustomKeyEventHandler, so without this bail Ctrl+K in the shell
      // opens the palette instead of reaching readline's kill-line.
      if (!cmdkCtrl.open && (e.target as Element | null)?.closest(".term-drawer")) return;
      if (!cmdkCtrl.open && document.querySelector(".scrim.on:not(.wd-review-scrim)")) return; // don't cover an open confirm dialog
      e.preventDefault();
      cmdkCtrl.toggle();
      return;
    }
    // vim-style "/" search — a real typed character elsewhere, so this needs
    // the text-input guard the metaKey/ctrlKey check above doesn't (nobody
    // types Ctrl+K into a text field the same way they'd type a bare "/").
    if (e.key === "/") {
      // Exact mask: ⌘/ , Ctrl+/ and ⌥/ all opened the palette because the
      // branch tested no modifiers at all. Shift is deliberately NOT excluded
      // — "/" is Shift-typed on AZERTY and QWERTZ, so rejecting Shift here
      // would make the key unreachable for those layouts entirely.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextInputFocused(e.target as Element | null)) return;
      if (!cmdkCtrl.open && document.querySelector(".scrim.on:not(.wd-review-scrim)")) return;
      e.preventDefault();
      cmdkCtrl.toggle();
    }
  }

  // How many rows carry a number. Nine because ⌥0 would have to mean "the
  // tenth", and a shortcut you have to think about is not one.
  const QUICK_MAX = 9;

  function onInputKeydown(e: KeyboardEvent) {
    // ⌥1-9 jumps straight to a row. `e.code`, NOT `e.key`: on macOS ⌥1 is a
    // dead-key combination that reports `key: "¡"` (⌥2 "™", ⌥3 "£" …), so a
    // key-based test matches nothing on the one platform where the modifier
    // is most natural. preventDefault is what stops those characters being
    // typed into the field.
    //
    // ⌥ and not ⌘ because ⌘1/2/3 are live pane-focus chords claimed at window
    // CAPTURE (keymap/host.ts), upstream of this handler — taking them back
    // would mean pushing the `palette` scope, which is defined in
    // scopedefs.ts and, like the terminal's was, never activated. That is a
    // real gap and a bigger change than this.
    if (e.altKey && !e.metaKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code)) {
      const n = Number(e.code.slice(5));
      const it = cmdkCtrl.results[n - 1];
      e.preventDefault();
      if (it) cmdkCtrl.jump(it);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      cmdkCtrl.setSel(cmdkCtrl.sel + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      cmdkCtrl.setSel(cmdkCtrl.sel - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      cmdkCtrl.setSel(0);
    } else if (e.key === "End") {
      e.preventDefault();
      cmdkCtrl.setSel(cmdkCtrl.results.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = cmdkCtrl.results[cmdkCtrl.sel];
      if ((e.metaKey || e.ctrlKey) && it?.type === "ref" && (it.kind === "branch" || it.kind === "remote")) {
        cmdkCtrl.checkoutRef(it);
      } else {
        cmdkCtrl.jump(it);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cmdkCtrl.close();
    }
  }

  // Pointer hover re-selects a row, but ignore synthetic mousemoves fired by
  // scrollIntoView itself (same "pointer didn't actually move" guard as the
  // legacy IIFE) so keyboard nav isn't hijacked by its own scroll.
  let lastX = -1,
    lastY = -1;
  function onListMousemove(e: MouseEvent) {
    if (e.clientX === lastX && e.clientY === lastY) return;
    lastX = e.clientX;
    lastY = e.clientY;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".cmdk-row");
    if (row) {
      const i = +row.dataset.i!;
      if (i !== cmdkCtrl.sel) cmdkCtrl.setSel(i);
    }
  }

  function onListClick(e: MouseEvent) {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".cmdk-row");
    if (row) {
      const it = cmdkCtrl.results[+row.dataset.i!];
      if ((e.metaKey || e.ctrlKey) && it?.type === "ref" && (it.kind === "branch" || it.kind === "remote")) {
        cmdkCtrl.checkoutRef(it);
      } else {
        cmdkCtrl.jump(it);
        if (cmdkCtrl.open) inputEl?.focus();
      }
    }
  }
</script>

<svelte:window on:keydown={onWindowKeydown} />

<div class="cmdk" id="cmdk" class:on={cmdkCtrl.open} aria-hidden={!cmdkCtrl.open}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- Mouse-only dismiss convenience; Escape on the auto-focused input below is the keyboard equivalent (same split as the original vanilla implementation). -->
  <div class="cmdk-scrim" id="cmdkScrim" onclick={() => cmdkCtrl.close()}></div>
  <div class="cmdk-panel" role="dialog" aria-modal="true" aria-label={t("cmdk.aria_palette")}>
    <div class="cmdk-inp">
      <span class="mag">&#9906;</span>
      <input
        id="cmdkInput"
        bind:this={inputEl}
        type="text"
        placeholder={t("cmdk.search_ph")}
        spellcheck="false"
        autocomplete="off"
        autocorrect="off"
        value={cmdkCtrl.query}
        oninput={(e) => cmdkCtrl.filter((e.target as HTMLInputElement).value)}
        onkeydown={onInputKeydown}
      />
      <kbd>esc</kbd>
    </div>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <!-- Composite combobox pattern: the input above owns focus + keyboard nav
         (Arrow/Home/End/Enter/Escape); this listbox is mouse/hover-driven only,
         never a separate tab stop. -->
    <div
      class="cmdk-list"
      id="cmdkList"
      role="listbox"
      aria-label={t("cmdk.aria_results")}
      bind:this={listEl}
      onclick={onListClick}
      onmousemove={onListMousemove}
    >
      {#if !cmdkCtrl.results.length}
        <div class="cmdk-empty">
          {cmdkCtrl.checkoutMode
            ? t("cmdk.empty_nobranch")
            : cmdkCtrl.hasData
              ? t("cmdk.empty_nomatch")
              : t("cmdk.empty_norepo")}
        </div>
      {:else}
        {#each cmdkCtrl.results as it, i (it.type + ":" + (it.type === "ref" ? it.name : it.type === "action" ? it.id : it.row))}
          <div class="cmdk-row" class:on={i === cmdkCtrl.sel} data-i={i} role="option" aria-selected={i === cmdkCtrl.sel}>
            <!-- The shortcut has to be visible to be a shortcut. aria-hidden
                 because a screen reader already announces position in the
                 listbox, and "1" read before every row would be noise.
                 Always rendered, EMPTY past the ninth: the span is what holds
                 the gutter open, and a list whose chips slide left at row ten
                 reads as a rendering bug rather than as "no shortcut here". -->
            <span class="cmdk-num" aria-hidden="true">{i < QUICK_MAX ? i + 1 : ""}</span>
            {#if it.type === "ref"}
              <span class="kind {it.kind}">{it.kind === "head" ? "branch" : it.kind}</span>
              <div class="main"><div class="ttl">{@html cmdkCtrl.hl(it.name)}</div></div>
              <span class="sha">{shortSha(it.sha)}</span>
            {:else if it.type === "action"}
              <span class="kind {it.badge === 'branch' ? 'head' : it.badge === 'remote' ? 'remote' : 'action'}">{it.badge ?? "action"}</span>
              <div class="main">
                <div class="ttl">{@html cmdkCtrl.hl(it.label)}</div>
                <div class="sub">{it.hint}</div>
              </div>
              {#if it.shortcut}
                <kbd class="cmdk-kbd">{it.shortcut}</kbd>
              {/if}
            {:else}
              <span class="kind">commit</span>
              <div class="main">
                <div class="ttl">{@html cmdkCtrl.hl(it.subject)}</div>
                <div class="sub">{@html cmdkCtrl.hl(it.author)}</div>
              </div>
              <span class="sha">{@html cmdkCtrl.hl(shortSha(it.sha))}</span>
            {/if}
          </div>
        {/each}
      {/if}
    </div>
    <div class="cmdk-foot">
      <span><kbd>&#8593;</kbd><kbd>&#8595;</kbd> {t("cmdk.foot_navigate")}</span><span><kbd>&#8629;</kbd> {cmdkCtrl.checkoutMode ? t("cmdk.foot_checkout") : t("cmdk.foot_jump")}</span>
      {#if cmdkCtrl.results[cmdkCtrl.sel]?.type === "ref" && (cmdkCtrl.results[cmdkCtrl.sel] as { kind?: string }).kind !== "tag" && (cmdkCtrl.results[cmdkCtrl.sel] as { kind?: string }).kind !== "head"}
        <span><kbd>{t("cmdk.foot_checkout_key")}</kbd> {t("cmdk.foot_checkout")}</span>
      {/if}
      <span class="sp" id="cmdkCount"
        >{cmdkCtrl.results.length
          ? t(cmdkCtrl.results.length === 1 ? "cmdk.result_one" : "cmdk.result_other", {
              n: cmdkCtrl.results.length + (cmdkCtrl.results.length >= CMD_CAP ? "+" : ""),
            })
          : ""}</span
      >
    </div>
  </div>
</div>
