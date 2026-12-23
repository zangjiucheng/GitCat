import { describe, expect, it } from "vitest";
import { flakeCountForArea, makeFlakes, stepFlakes } from "./winter";

describe("makeFlakes", () => {
  it("creates flakes inside the viewport with sane ranges", () => {
    const flakes = makeFlakes(10, 800, 600, () => 0.5);
    expect(flakes).toHaveLength(10);
    for (const f of flakes) {
      expect(f.x).toBe(400);
      expect(f.y).toBe(300);
      expect(f.r).toBeGreaterThanOrEqual(0.8);
      expect(f.r).toBeLessThanOrEqual(2.7);
      expect(f.vy).toBeGreaterThanOrEqual(14);
      expect(f.alpha).toBeGreaterThan(0);
      expect(f.alpha).toBeLessThanOrEqual(0.5);
    }
  });

  it("clamps negative counts to empty", () => {
    expect(makeFlakes(-1, 800, 600)).toEqual([]);
  });
});

describe("flakeCountForArea", () => {
  it("scales with area and caps at 140", () => {
    expect(flakeCountForArea(1000, 700)).toBe(50);
    expect(flakeCountForArea(3840, 2160)).toBe(140);
    expect(flakeCountForArea(0, 0)).toBe(0);
  });
});

describe("stepFlakes", () => {
  it("falls and wraps past the bottom", () => {
    const flakes = makeFlakes(1, 100, 100, () => 0.5); // y=50, vy=27
    stepFlakes(flakes, 2, 100, 100, 0);
    expect(flakes[0].y).toBe(-flakes[0].r);
  });

  it("ignores non-positive dt", () => {
    const flakes = makeFlakes(1, 100, 100, () => 0.5);
    const before = { ...flakes[0] };
    stepFlakes(flakes, 0, 100, 100, 1);
    expect(flakes[0]).toEqual(before);
  });
});
