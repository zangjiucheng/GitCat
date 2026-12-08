import { describe, expect, it } from "vitest";
import {
  BAR_SLOP_ABOVE,
  BAR_SLOP_BELOW,
  DROP_ZONE_BELOW,
  dropZone,
  insertionSlot,
  isNoopSlot,
  passedThreshold,
  slotToIndex,
  zoneOf,
} from "./tabdrag.ts";

// Three 100px tabs starting after a 90px Dashboard tab.
const TABS = [
  { left: 90, right: 190 },
  { left: 192, right: 292 },
  { left: 294, right: 394 },
];

describe("insertionSlot", () => {
  it("flips at each tab's midpoint", () => {
    expect(insertionSlot(0, TABS)).toBe(0);
    expect(insertionSlot(139, TABS)).toBe(0);
    expect(insertionSlot(141, TABS)).toBe(1);
    expect(insertionSlot(243, TABS)).toBe(2);
    expect(insertionSlot(344, TABS)).toBe(3);
    expect(insertionSlot(5000, TABS)).toBe(3);
  });

  it("is slot 0 with no tabs at all", () => {
    expect(insertionSlot(100, [])).toBe(0);
  });
});

describe("slotToIndex / isNoopSlot", () => {
  it("accounts for the dragged tab leaving its own place", () => {
    // [a b c], drag a (0): slot 3 = after c = final index 2
    expect(slotToIndex(0, 3)).toBe(2);
    // drag c (2) to slot 0 = before a
    expect(slotToIndex(2, 0)).toBe(0);
    // drag a (0) to slot 2 = between b and c = final index 1
    expect(slotToIndex(0, 2)).toBe(1);
  });

  it("treats both gaps beside the tab as no move", () => {
    expect(isNoopSlot(1, 1)).toBe(true);
    expect(isNoopSlot(1, 2)).toBe(true);
    expect(isNoopSlot(1, 0)).toBe(false);
    expect(isNoopSlot(1, 3)).toBe(false);
  });
});

describe("passedThreshold", () => {
  it("needs a few px of travel in any direction", () => {
    expect(passedThreshold(0, 0)).toBe(false);
    expect(passedThreshold(3, 3)).toBe(false);
    expect(passedThreshold(5, 0)).toBe(true);
    expect(passedThreshold(-4, -4)).toBe(true);
  });
});

describe("zoneOf", () => {
  const bar = { left: 0, top: 0, right: 1440, bottom: 34 };
  const vp = { width: 1440, height: 900 };

  it("counts the bar with slop above (title bar) and below", () => {
    expect(zoneOf(300, 17, bar, vp)).toBe("bar");
    expect(zoneOf(300, -BAR_SLOP_ABOVE, bar, vp)).toBe("bar");
    expect(zoneOf(300, 34 + BAR_SLOP_BELOW, bar, vp)).toBe("bar");
  });

  it("is the window below the bar's slop, and outside past any edge", () => {
    expect(zoneOf(300, 34 + BAR_SLOP_BELOW + 1, bar, vp)).toBe("window");
    expect(zoneOf(300, 899, bar, vp)).toBe("window");
    expect(zoneOf(300, -BAR_SLOP_ABOVE - 1, bar, vp)).toBe("outside");
    expect(zoneOf(-1, 400, bar, vp)).toBe("outside");
    expect(zoneOf(1440, 400, bar, vp)).toBe("outside");
    expect(zoneOf(300, 900, bar, vp)).toBe("outside");
    // Beside the window at bar height is outside too: the bar's own x range
    // ends at the window edge.
    expect(zoneOf(1500, 10, bar, vp)).toBe("outside");
  });
});

describe("dropZone", () => {
  it("extends the bar a little downward", () => {
    expect(dropZone({ left: 0, top: 0, right: 800, bottom: 34 })).toEqual({
      left: 0,
      top: 0,
      right: 800,
      bottom: 34 + DROP_ZONE_BELOW,
    });
  });

  it("is null for a bar that is not laid out", () => {
    expect(dropZone({ left: 0, top: 0, right: 0, bottom: 0 })).toBeNull();
  });
});
