<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { terminalCtrl } from "./terminal.svelte.ts";
  import { IN_TAURI } from "../../ipc/env";
  import { t } from "@/i18n/i18n.svelte.ts";
  import { Terminal as XTerm } from "@xterm/xterm";
  import { FitAddon } from "@xterm/addon-fit";
  import "@xterm/xterm/css/xterm.css";
  import { keymap } from "@/keymap/registry.ts";
  import { focusPane } from "@/keymap/panes.ts";
  import { shortcutLabel } from "@/keymap/label.ts";
  import type { ScopeHandle } from "@/keymap/scopes.ts";

  let containerEl: HTMLDivElement;
  let xterm: XTerm | undefined;
  let fitAddon: FitAddon | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let scope: ScopeHandle | null = null;

  // Reads the app's own CSS custom properties (same `getComputedStyle`
  // technique legacy/main.ts's readTheme() uses for the canvas) so the
  // embedded terminal's colors track the current light/dark theme instead
  // of a hardcoded palette that would clash with whichever one is active.
  function xtermTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name: string) => cs.getPropertyValue(name).trim() || undefined;
    return {
      background: v("--bg"),
      foreground: v("--text"),
      cursor: v("--accent"),
      cursorAccent: v("--bg"),
      selectionBackground: v("--elevated"),
      black: v("--bg"),
      brightBlack: v("--muted"),
      white: v("--text"),
      brightWhite: v("--text"),
      red: v("--danger"),
      brightRed: v("--danger"),
      green: v("--success"),
      brightGreen: v("--success"),
      yellow: v("--warning"),
      brightYellow: v("--warning"),
      blue: v("--accent"),
      brightBlue: v("--accent"),
      magenta: v("--accent2"),
      brightMagenta: v("--accent2"),
      cyan: v("--accent2"),
      brightCyan: v("--accent2"),
    };
  }

  // xterm.js passes `fontFamily` into a 2D <canvas> context (`ctx.font`), which
  // cannot resolve CSS custom properties (`var(--mono)`), and WebKit's canvas
  // font parser handles `ui-monospace` inconsistently — both fall back to a
  // proportional font drawn inside oversized cells. Resolve `--mono` to a
  // concrete monospace font stack instead.
  function xtermFontFamily(): string {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--mono").trim();
    const concrete = raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "ui-monospace")
      .join(", ");
    return concrete || '"SF Mono", Menlo, Monaco, "Cascadia Code", Consolas, monospace';
  }

  onMount(() => {
    // Fire-and-forget: the picker just renders empty (no distros beyond
    // Default) until this resolves, same as any other cached-on-first-use
    // list in this codebase. Cheap and idempotent — see loadDistros' own doc
    // comment — so calling it every mount is fine even though the drawer
    // itself is only ever mounted once (#82).
    void terminalCtrl.loadDistros();

    xterm = new XTerm({ fontFamily: xtermFontFamily(), fontSize: 13, lineHeight: 1.2, cursorBlink: true, theme: xtermTheme() });
    fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(containerEl);
    xterm.onData((data) => terminalCtrl.write(data));

    // #142. Two different listener PHASES shadow the shell, so this is half the
    // fix and the `terminal` scope (scopedefs.ts) is the other half.
    //
    // The keymap dispatcher listens at window CAPTURE (host.ts:50), upstream of
    // this entirely — nothing done here can stop it, which is what the modal
    // scope is for. Everything else in the app listens on the BUBBLE phase
    // (`svelte:window on:keydown` in the islands, `document.addEventListener`
    // in legacy/main.ts — verified: there is not one capture listener among
    // them). xterm attaches its own handler to the helper textarea and does not
    // stop those, so `Ctrl+K` in the shell reached the app. stopPropagation
    // here is upstream of every one of them, at once, instead of a `.term-drawer`
    // bail per handler.
    //
    // Returning true means "xterm, go ahead and process this" — the shell still
    // gets the key. The exception is the one key that has to leave: returning
    // false makes xterm ignore it and lets it propagate, so the app can act on
    // it (see actions/terminal.ts).
    xterm.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (e.key === "Escape" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) return false;
      e.stopPropagation();
      return true;
    });
    // attachOutput, not a bare assignment: anything the shell said before this
    // component existed is still queued, and this is what flushes it.
    terminalCtrl.attachOutput((bytes) => xterm?.write(bytes), () => xterm?.reset());

    // Re-theme on a light/dark toggle — same "no change event exists,
    // observe the attribute directly" approach the rest of this codebase
    // has no precedent for yet, since every other themed surface is CSS
    // custom properties the browser recomputes on its own; xterm.js's
    // colors are baked into its own renderer at construction time instead.
    const themeObserver = new MutationObserver(() => {
      if (xterm) xterm.options.theme = xtermTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    resizeObserver = new ResizeObserver(() => {
      if (!terminalCtrl.open || !fitAddon || !xterm) return;
      fitAddon.fit();
      terminalCtrl.resize(xterm.cols, xterm.rows);
    });
    resizeObserver.observe(containerEl);

    // Scope activation follows FOCUS, not the drawer's open state: with the
    // drawer open but the graph focused, app chords must still work. focusin /
    // focusout bubble, so one pair on the container covers xterm's helper
    // textarea without reaching into its internals.
    //
    // No autoFocus (focus is already here, that is what just fired), no
    // restoreFocus (focusout means something else has already taken it, and
    // putting it back would fight the user), no trapTab (ScopeOpts' own doc:
    // "the terminal must hand it to the shell").
    const onFocusIn = () => {
      scope ??= keymap.pushScope("terminal", { el: containerEl, autoFocus: false, restoreFocus: false, trapTab: false });
    };
    const onFocusOut = (e: FocusEvent) => {
      // relatedTarget still inside the drawer means focus moved WITHIN the
      // terminal (the close button, the resize handle), not out of it.
      if (containerEl.contains(e.relatedTarget as Node | null)) return;
      scope?.release();
      scope = null;
    };
    containerEl.addEventListener("focusin", onFocusIn);
    containerEl.addEventListener("focusout", onFocusOut);

    return () => {
      themeObserver.disconnect();
      containerEl.removeEventListener("focusin", onFocusIn);
      containerEl.removeEventListener("focusout", onFocusOut);
    };
  });

  onDestroy(() => {
    // Before the xterm is disposed: a scope left on the stack would keep the
    // walk terminating at a terminal that no longer exists.
    scope?.release();
    scope = null;
    resizeObserver?.disconnect();
    terminalCtrl.detachOutput();
    xterm?.dispose();
  });

  // The controller resets the view BEFORE delivering a new session's bytes.
  // A reactive reset here can run after the shell's first screen and erase it.
  // Opening the drawer (first spawn OR
  // re-showing after `hide()`) re-fits and re-focuses — deferred a frame so
  // `fit()` measures the drawer's real, already-visible size rather than a
  // mid-transition one.
  $effect(() => {
    void terminalCtrl.sessionId;
    const isOpen = terminalCtrl.open;
    if (!isOpen) {
      if (document.activeElement?.closest(".term-drawer")) {
        scope?.release();
        scope = null;
        focusPane("graph");
      }
      return;
    }
    if (isOpen) {
      const frame = requestAnimationFrame(() => {
        if (!terminalCtrl.open || !fitAddon || !xterm) return;
        fitAddon.fit();
        terminalCtrl.resize(xterm.cols, xterm.rows);
        xterm.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  });

  let dragStartY = 0;
  let dragStartH = 0;
  // Same "CSS custom property + pointer drag" idiom legacy/main.ts's
  // wireResizeHandle() uses for the sidebar/detail panes, reimplemented
  // locally rather than reusing that function — it's legacy/main.ts-scoped
  // (module-private, column-resize only) and this is a brand-new island.
  function onDragStart(e: PointerEvent) {
    e.preventDefault();
    dragStartY = e.clientY;
    dragStartH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--term-h")) || 280;
    document.addEventListener("pointermove", onDragMove);
    document.addEventListener("pointerup", onDragEnd);
  }
  function setTermHeight(h: number) {
    document.documentElement.style.setProperty("--term-h", Math.max(140, Math.min(window.innerHeight * 0.8, h)) + "px");
  }
  function onDragMove(e: PointerEvent) {
    setTermHeight(dragStartH + (dragStartY - e.clientY));
  }
  // Keyboard resize (#136), the same steps as Splitter.svelte and the panel
  // edges: ↑ grows the drawer, ↓ shrinks it, 8px a press or 32px with Shift;
  // Home goes back to the stylesheet's default height.
  function onDragKey(e: KeyboardEvent) {
    const root = document.documentElement;
    if (e.key === "Home") {
      root.style.removeProperty("--term-h");
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const cur = parseFloat(getComputedStyle(root).getPropertyValue("--term-h")) || 280;
      const step = e.shiftKey ? 32 : 8;
      setTermHeight(cur + (e.key === "ArrowUp" ? step : -step));
    } else return;
    e.preventDefault();
  }
  function onDragEnd() {
    document.removeEventListener("pointermove", onDragMove);
    document.removeEventListener("pointerup", onDragEnd);
  }
</script>

<div class="term-drawer" class:on={terminalCtrl.open}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="term-drag"
    role="separator"
    aria-orientation="horizontal"
    aria-label={t("terminal.resize_label")}
    tabindex="0"
    onpointerdown={onDragStart}
    onkeydown={onDragKey}
  ></div>
  <div class="term-head">
    <span class="term-title"><span class="term-ic" aria-hidden="true">&gt;_</span> {t("terminal.title")}</span>
    <!-- #142 asked for a way out that is "documented, discoverable". The help
         sheet covers documented (terminal.focusOut carries a help entry);
         this is discoverable — it is in front of the one person who needs it,
         at the moment they need it. Escape is not offered because the shell
         owns it. -->
    <span class="term-hint mut">{t("terminal.focus_out_hint")} <kbd>{shortcutLabel("terminalFocusOut")}</kbd></span>
    {#if terminalCtrl.distros.length > 0}
      <!-- Only worth showing when there's an actual choice beyond the single
           (native) default — a machine with no WSL at all has nothing else
           to offer here. -->
      <select
        class="term-shell"
        aria-label={t("terminal.shell_picker_label")}
        disabled={terminalCtrl.busy}
        value={terminalCtrl.shell ?? ""}
        onchange={(e) => terminalCtrl.setShell(e.currentTarget.value || null)}
      >
        <option value="">{t("terminal.shell_default")}</option>
        {#each terminalCtrl.distros as distro (distro)}
          <option value={distro}>{distro}</option>
        {/each}
      </select>
    {/if}
    <button class="term-x" title={t("common.close")} aria-label={t("terminal.aria_close")} onclick={() => terminalCtrl.closeSession()}>&#10005;</button>
  </div>
  <div class="term-body">
    <div class="term-xterm" bind:this={containerEl}></div>
    {#if !IN_TAURI}
      <div class="term-overlay mut">{t("terminal.demo_pre")}<b>{terminalCtrl.repo}</b>{t("terminal.demo_post")}</div>
    {:else if terminalCtrl.busy}
      <div class="term-overlay mut"><span class="spinner"></span> {t("terminal.starting")}</div>
    {/if}
  </div>
</div>
