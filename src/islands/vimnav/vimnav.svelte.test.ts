// Tests for the vim-nav controller. Same isolation strategy as
// filterrepo.svelte.test.ts / resolver.svelte.test.ts / bisect.svelte.test.ts:
// legacy/bridge is mocked so legacy/main.ts (a whole vanilla canvas app that
// boots on import) is never evaluated. See that file's header comment for
// the full rationale.
//
// Canvas-selection movement (moveCanvasSelection/jumpCanvasSelection/
// pageCanvasSelection) IS covered here against the mock below, but real
// canvas/scroll behavior is only truly verified by hand (see the plan's
// manual verification checklist) — this suite proves the row-index math,
// not the pixels.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../legacy/bridge", () => {
  const state = { selectedRow: -1, scrollTarget: 0 };
  const layout = { rowH: 20 };
  const view = { cssH: 200 };
  return {
    state,
    layout,
    view,
    G: { N: 100 },
    clampScroll: vi.fn((v: number) => Math.max(0, v)),
    select: vi.fn((row: number) => {
      state.selectedRow = row;
    }),
    isFoldRow: vi.fn(() => false),
    expandFold: vi.fn(),
  };
});

// detailCtrl is mocked so importing vimnav (which now imports it for the
// Enter → open-diff binding) never drags in the whole detail island graph —
// same isolation reasoning as the bridge mock above.
vi.mock("../detail/detail.svelte.ts", () => ({
  detailCtrl: { commit: null as unknown, expandDiff: vi.fn() },
}));

import * as bridge from "../../legacy/bridge";
import { detailCtrl } from "../detail/detail.svelte.ts";
import {
  isTextInputFocused,
  moveDomFocus,
  moveCanvasSelection,
  jumpCanvasSelection,
  pageCanvasSelection,
  openSelectedCommitDiff,
  noteGKey,
  noteNonGKey,
  handleGlobalKeydown,
  vimnavCtrl,
} from "./vimnav.svelte.ts";

beforeEach(() => {
  document.body.innerHTML = "";
  (bridge.state as any).selectedRow = -1;
  (bridge.state as any).scrollTarget = 0;
  (detailCtrl as any).commit = null;
  vi.mocked(detailCtrl.expandDiff).mockClear();
  vi.mocked(bridge.isFoldRow).mockImplementation(() => false);
  vi.mocked(bridge.expandFold).mockClear();
  noteNonGKey();
});

describe("isTextInputFocused", () => {
  it("is true for input/textarea/select/contenteditable, false for a plain element", () => {
    document.body.innerHTML = `
      <input id="i" /><textarea id="t"></textarea><select id="s"></select>
      <div id="ce" contenteditable="true"></div><div id="plain"></div>
    `;
    expect(isTextInputFocused(document.getElementById("i"))).toBe(true);
    expect(isTextInputFocused(document.getElementById("t"))).toBe(true);
    expect(isTextInputFocused(document.getElementById("s"))).toBe(true);
    expect(isTextInputFocused(document.getElementById("ce"))).toBe(true);
    expect(isTextInputFocused(document.getElementById("plain"))).toBe(false);
  });

  it("is true for an element nested inside a contenteditable ancestor", () => {
    document.body.innerHTML = `<div contenteditable="true"><span id="inner">x</span></div>`;
    expect(isTextInputFocused(document.getElementById("inner"))).toBe(true);
  });

  it("is false for null (nothing focused)", () => {
    expect(isTextInputFocused(null)).toBe(false);
  });
});

describe("moveDomFocus", () => {
  function setUpList() {
    document.body.innerHTML = `
      <div data-vimnav-list>
        <div id="r0" tabindex="0"></div>
        <div id="r1" tabindex="0"></div>
        <div id="r2" tabindex="0"></div>
      </div>
    `;
  }

  it("returns false when nothing is focused inside a vimnav-list", () => {
    document.body.innerHTML = `<div id="r0" tabindex="0"></div>`;
    document.getElementById("r0")!.focus();
    expect(moveDomFocus(1)).toBe(false);
  });

  it("moves focus to the next row", () => {
    setUpList();
    document.getElementById("r0")!.focus();
    expect(moveDomFocus(1)).toBe(true);
    expect(document.activeElement?.id).toBe("r1");
  });

  it("moves focus to the previous row", () => {
    setUpList();
    document.getElementById("r2")!.focus();
    expect(moveDomFocus(-1)).toBe(true);
    expect(document.activeElement?.id).toBe("r1");
  });

  it("stops at the last row instead of wrapping", () => {
    setUpList();
    document.getElementById("r2")!.focus();
    expect(moveDomFocus(1)).toBe(true);
    expect(document.activeElement?.id).toBe("r2");
  });

  it("stops at the first row instead of wrapping", () => {
    setUpList();
    document.getElementById("r0")!.focus();
    expect(moveDomFocus(-1)).toBe(true);
    expect(document.activeElement?.id).toBe("r0");
  });

  it("lands on the first row when the container itself has focus", () => {
    document.body.innerHTML = `
      <div data-vimnav-list tabindex="-1" id="container">
        <div id="r0" tabindex="0"></div>
        <div id="r1" tabindex="0"></div>
      </div>
    `;
    document.getElementById("container")!.focus();
    expect(moveDomFocus(1)).toBe(true);
    expect(document.activeElement?.id).toBe("r0");
  });
});

describe("canvas selection movement", () => {
  it("moveCanvasSelection starts at row 0 going forward with nothing selected", () => {
    moveCanvasSelection(1);
    expect(bridge.state.selectedRow).toBe(0);
  });

  it("moveCanvasSelection starts at the last row going backward with nothing selected", () => {
    moveCanvasSelection(-1);
    expect(bridge.state.selectedRow).toBe(99);
  });

  it("moveCanvasSelection steps by one and clamps at the bounds", () => {
    (bridge.state as any).selectedRow = 5;
    moveCanvasSelection(1);
    expect(bridge.state.selectedRow).toBe(6);

    (bridge.state as any).selectedRow = 0;
    moveCanvasSelection(-1);
    expect(bridge.state.selectedRow).toBe(0);

    (bridge.state as any).selectedRow = 99;
    moveCanvasSelection(1);
    expect(bridge.state.selectedRow).toBe(99);
  });

  it("jumpCanvasSelection jumps to the first/last row", () => {
    jumpCanvasSelection("first");
    expect(bridge.state.selectedRow).toBe(0);
    jumpCanvasSelection("last");
    expect(bridge.state.selectedRow).toBe(99);
  });

  it("pageCanvasSelection moves by roughly half a viewport's rows and clamps", () => {
    // view.cssH=200, layout.rowH=20 -> half-page = floor((200*0.5)/20) = 5 rows
    (bridge.state as any).selectedRow = 10;
    pageCanvasSelection(1);
    expect(bridge.state.selectedRow).toBe(15);
    pageCanvasSelection(-1);
    expect(bridge.state.selectedRow).toBe(10);

    (bridge.state as any).selectedRow = 97;
    pageCanvasSelection(1);
    expect(bridge.state.selectedRow).toBe(99);
  });
});

describe("handleGlobalKeydown — modifier guard (regression: Ctrl/Cmd+K used to also scroll the canvas)", () => {
  // BUG: `e.key` is the same "k" whether or not Ctrl/Cmd is held — the bare
  // j/k/g/G/? bindings used to match on `e.key` alone, so Ctrl/Cmd+K (opening
  // the command palette, handled entirely elsewhere by Cmdk.svelte) ALSO
  // tripped this file's own "k" -> move-selection-up handler underneath it.
  function key(k: string, opts: Partial<KeyboardEventInit> = {}): KeyboardEvent {
    return new KeyboardEvent("keydown", { key: k, cancelable: true, ...opts });
  }

  it("Ctrl+K does not move the canvas selection, and leaves the event unhandled for the command palette", () => {
    const e = key("k", { ctrlKey: true });
    handleGlobalKeydown(e);
    expect(bridge.state.selectedRow).toBe(-1);
    expect(e.defaultPrevented).toBe(false);
  });

  it("Cmd+K (metaKey, e.g. macOS) is likewise left alone", () => {
    const e = key("k", { metaKey: true });
    handleGlobalKeydown(e);
    expect(bridge.state.selectedRow).toBe(-1);
    expect(e.defaultPrevented).toBe(false);
  });

  it("a bare k/j (no modifier) still moves the canvas selection — the fix only excludes the modified case", () => {
    const upEvent = key("k");
    handleGlobalKeydown(upEvent);
    expect(bridge.state.selectedRow).toBe(99); // nothing selected yet — "up" wraps to the last row, matching moveCanvasSelection's own test above
    expect(upEvent.defaultPrevented).toBe(true);

    (bridge.state as any).selectedRow = -1;
    handleGlobalKeydown(key("j"));
    expect(bridge.state.selectedRow).toBe(0);
  });

  it("Ctrl+G and Ctrl+? are likewise left alone, not just Ctrl+K", () => {
    handleGlobalKeydown(key("g", { ctrlKey: true }));
    handleGlobalKeydown(key("G", { ctrlKey: true }));
    handleGlobalKeydown(key("?", { ctrlKey: true }));
    expect(bridge.state.selectedRow).toBe(-1);
    expect(vimnavCtrl.helpOpen).toBe(false);
  });

  it("a bare ? (no modifier) still opens the help overlay", () => {
    handleGlobalKeydown(key("?"));
    expect(vimnavCtrl.helpOpen).toBe(true);
    vimnavCtrl.closeHelp();
  });

  it("Ctrl+D/Ctrl+U still fire — the one binding that DOES require a modifier — unaffected by the fix", () => {
    (bridge.state as any).selectedRow = 10;
    handleGlobalKeydown(key("d", { ctrlKey: true }));
    expect(bridge.state.selectedRow).toBe(15); // matches pageCanvasSelection's own test above

    handleGlobalKeydown(key("u", { ctrlKey: true }));
    expect(bridge.state.selectedRow).toBe(10);
  });

  it("Cmd+Shift+U does NOT trigger half-page-up — it belongs to 'jump to Uncommitted changes' (macOS WebKit reports ⌘⇧U's key as 'u', so the half-page binding must exclude Shift)", () => {
    (bridge.state as any).selectedRow = 10;
    const e = key("u", { metaKey: true, shiftKey: true });
    handleGlobalKeydown(e);
    expect(bridge.state.selectedRow).toBe(10); // selection untouched — no half-page-up stole it
    expect(e.defaultPrevented).toBe(false); // left unhandled for legacy/main.ts's ⌘⇧U handler
  });

  it("a bare d/u (no modifier) does nothing — only the Ctrl/Cmd form is bound", () => {
    (bridge.state as any).selectedRow = 10;
    handleGlobalKeydown(key("d"));
    expect(bridge.state.selectedRow).toBe(10);
  });

  it("Alt+K is also excluded, defensively, even though nothing in this app binds Alt+letter today", () => {
    const e = key("k", { altKey: true });
    handleGlobalKeydown(e);
    expect(bridge.state.selectedRow).toBe(-1);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("the help overlay's scope and focus", () => {
  const key = (k: string) => new KeyboardEvent("keydown", { key: k, cancelable: true });

  // The overlay hands focus to its own scrollable body — the list is longer
  // than a short window and .modal-body is the only thing that scrolls. That
  // makes two things the controller's job rather than the view's.
  beforeEach(() => {
    if (vimnavCtrl.helpOpen) vimnavCtrl.closeHelp();
  });

  it("snapshots the scope of the pane that was focused, not the one at render time", () => {
    // The body it focuses sits in the scrim, outside every [data-pane], so
    // reading document.activeElement again later answers "global" — and the
    // leading group, the whole reason the list is generated, would vanish.
    document.body.innerHTML = `<div data-pane="sidebar" tabindex="-1"><button id="row"></button></div>`;
    document.getElementById("row")!.focus();

    handleGlobalKeydown(key("?"));
    expect(vimnavCtrl.helpOpen).toBe(true);
    expect(vimnavCtrl.helpScope).toBe("sidebar");

    // Focus then moves into the overlay, as the view does on open.
    document.getElementById("row")!.blur();
    expect(vimnavCtrl.helpScope).toBe("sidebar");
  });

  it("gives focus back to where it came from when it closes", () => {
    // The scrim hides with visibility, not display, so focus left inside it
    // would stay on a node the user can no longer see.
    document.body.innerHTML = `<div data-pane="graph" tabindex="-1"><button id="row"></button></div>`;
    const row = document.getElementById("row")!;
    row.focus();

    vimnavCtrl.openHelp();
    document.body.insertAdjacentHTML("beforeend", `<div id="vimNavHelpScrim"><div id="body" tabindex="-1"></div></div>`);
    document.getElementById("body")!.focus();

    vimnavCtrl.closeHelp();
    expect(document.activeElement).toBe(row);
  });

  it("lets go of the hidden overlay even when the node it came from is gone", () => {
    document.body.innerHTML = `<div data-pane="graph" tabindex="-1"><button id="row"></button></div>`;
    document.getElementById("row")!.focus();

    vimnavCtrl.openHelp();
    // The pane re-renders while the overlay is up; the saved node is detached.
    document.body.innerHTML = `<div id="vimNavHelpScrim"><div id="body" tabindex="-1"></div></div>`;
    const body = document.getElementById("body")!;
    body.focus();

    vimnavCtrl.closeHelp();
    expect(document.activeElement).not.toBe(body);
  });

  it("does not re-snapshot the scope when ? closes an overlay that is already open", () => {
    document.body.innerHTML = `<div data-pane="sidebar" tabindex="-1"><button id="row"></button></div>`;
    document.getElementById("row")!.focus();
    handleGlobalKeydown(key("?"));
    expect(vimnavCtrl.helpScope).toBe("sidebar");

    handleGlobalKeydown(key("?")); // toggles closed
    expect(vimnavCtrl.helpOpen).toBe(false);
    expect(vimnavCtrl.helpScope).toBe("sidebar");
  });
});

describe("gg chord detection", () => {
  it("does not fire on the first g", () => {
    expect(noteGKey(1000)).toBe(false);
  });

  it("fires when a second g arrives within the timeout", () => {
    noteGKey(1000);
    expect(noteGKey(1300)).toBe(true);
  });

  it("does not fire when the second g arrives after the timeout", () => {
    noteGKey(1000);
    expect(noteGKey(2000)).toBe(false);
  });

  it("resets after firing so a third g starts a fresh chord", () => {
    noteGKey(1000);
    expect(noteGKey(1200)).toBe(true);
    expect(noteGKey(1250)).toBe(false);
  });

  it("noteNonGKey clears a pending chord", () => {
    noteGKey(1000);
    noteNonGKey();
    expect(noteGKey(1100)).toBe(false); // treated as a fresh first "g", not a completion
  });
});

describe("openSelectedCommitDiff", () => {
  it("no-ops (returns false, never calls expandDiff) when no commit is selected", () => {
    (detailCtrl as any).commit = null;
    expect(openSelectedCommitDiff()).toBe(false);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
  });

  it("expands the diff (returns true) when a commit is selected", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    expect(openSelectedCommitDiff()).toBe(true);
    expect(detailCtrl.expandDiff).toHaveBeenCalledOnce();
  });
});

describe("handleGlobalKeydown — Enter opens the selected commit's diff", () => {
  function enter(target?: Element, opts: Partial<KeyboardEventInit> = {}): KeyboardEvent {
    const e = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, ...opts });
    // handleGlobalKeydown is called directly here (not dispatched), so e.target
    // is null unless we set it — mirror the focused element the handler reads.
    if (target) Object.defineProperty(e, "target", { value: target, configurable: true });
    return e;
  }

  it("opens the diff and prevents default when a commit is selected and focus is neutral", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    const e = enter();
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  it("does nothing (and does not preventDefault) when no commit is selected", () => {
    (detailCtrl as any).commit = null;
    const e = enter();
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("leaves Enter alone when focus is on a [data-vimnav-list] row (the row owns Enter)", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    document.body.innerHTML = `<div data-vimnav-list><div id="r0" tabindex="0"></div></div>`;
    const e = enter(document.getElementById("r0")!);
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("leaves Enter alone when focus is on a button (keeps native activation)", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    document.body.innerHTML = `<button id="b">Go</button>`;
    const e = enter(document.getElementById("b")!);
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("does not fire while another scrim is open (including the expanded diff itself, a .scrim.on)", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    document.body.innerHTML = `<div class="scrim on"></div>`;
    const e = enter();
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("is left unhandled when a modifier is held (Ctrl+Enter)", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    const e = enter(undefined, { ctrlKey: true });
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("expands a selected fold row instead of opening a diff", () => {
    (bridge.state as any).selectedRow = 7;
    vi.mocked(bridge.isFoldRow).mockImplementation((r: number) => r === 7);
    const e = enter();
    handleGlobalKeydown(e);
    expect(bridge.expandFold).toHaveBeenCalledWith(7);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
  });

  it("leaves a fold row alone while another scrim is open", () => {
    (bridge.state as any).selectedRow = 7;
    vi.mocked(bridge.isFoldRow).mockImplementation((r: number) => r === 7);
    document.body.innerHTML = `<div class="scrim on"></div>`;
    handleGlobalKeydown(enter());
    expect(bridge.expandFold).not.toHaveBeenCalled();
  });

  it("is ignored while typing in a text input", () => {
    (detailCtrl as any).commit = { sha: "abc1234" };
    document.body.innerHTML = `<input id="i" />`;
    const e = enter(document.getElementById("i")!);
    handleGlobalKeydown(e);
    expect(detailCtrl.expandDiff).not.toHaveBeenCalled();
  });
});
