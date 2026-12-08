// Pure geometry for dragging a repository tab (see tabdrag.svelte.ts for the
// pointer state machine that uses it). Everything here is in the window's
// client space (CSS px, `clientX`/`clientY`), which pointer capture keeps
// reporting even after the cursor has left the window.

export type Span = { left: number; right: number };
export type Box = { left: number; top: number; right: number; bottom: number };

/** Pointer travel before a press on a tab becomes a drag rather than a click. */
export const DRAG_THRESHOLD = 5;

/**
 * How far past the bar a pointer still counts as "on the bar". Above covers the
 * native title bar (the tab bar is the first row of the page), so overshooting
 * upward while reordering does not tear the tab off into a new window.
 */
export const BAR_SLOP_ABOVE = 40;
export const BAR_SLOP_BELOW = 24;

/**
 * Extra depth below another window's bar that still takes a dropped tab. Kept
 * smaller than BAR_SLOP_BELOW: a drop on a window you can see but that is not
 * the one you dragged from should mean its tab strip, not its graph.
 */
export const DROP_ZONE_BELOW = 12;

export function passedThreshold(dx: number, dy: number, threshold = DRAG_THRESHOLD): boolean {
  return dx * dx + dy * dy >= threshold * threshold;
}

/**
 * The gap a pointer at `x` points at among `tabs` (visual order): 0 is before
 * the first tab, `tabs.length` after the last. Decided by each tab's midpoint,
 * so the gap flips as the pointer crosses half a tab — the same rule browser
 * tab strips use.
 */
export function insertionSlot(x: number, tabs: readonly Span[]): number {
  for (let i = 0; i < tabs.length; i++) {
    if (x < (tabs[i].left + tabs[i].right) / 2) return i;
  }
  return tabs.length;
}

/**
 * The index a tab currently at `from` ends up at when dropped into `slot`
 * (slots counted with the tab still in place). The two slots touching the tab
 * itself (`from`, `from + 1`) both mean "where it already is".
 */
export function slotToIndex(from: number, slot: number): number {
  return slot > from ? slot - 1 : slot;
}

/** True when dropping `from` into `slot` would change nothing. */
export function isNoopSlot(from: number, slot: number): boolean {
  return slot === from || slot === from + 1;
}

export type Zone = "bar" | "window" | "outside";

/**
 * Where a drag pointer is: over (or near) this window's tab bar, elsewhere in
 * the window, or outside the window altogether.
 */
export function zoneOf(x: number, y: number, bar: Box, viewport: { width: number; height: number }): Zone {
  const onBarX = x >= bar.left && x <= bar.right;
  const onBarY = y >= bar.top - BAR_SLOP_ABOVE && y <= bar.bottom + BAR_SLOP_BELOW;
  if (onBarX && onBarY) return "bar";
  if (x >= 0 && y >= 0 && x < viewport.width && y < viewport.height) return "window";
  return "outside";
}

/**
 * The rectangle this window reports to the backend as its drop zone for tabs
 * dragged in from OTHER windows; `null` when the bar is not laid out (a
 * diff-only window hides it, so it takes no tabs).
 */
export function dropZone(bar: Box): Box | null {
  if (bar.right - bar.left <= 0 || bar.bottom - bar.top <= 0) return null;
  return { left: bar.left, top: bar.top, right: bar.right, bottom: bar.bottom + DROP_ZONE_BELOW };
}
