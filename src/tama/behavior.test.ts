import { describe, expect, it } from "vitest";
import { gazeAt, idleAt, blinkAt, discovery, expression, reactionFor, transition, walkFrame, fit } from "./behavior";

describe("Tama's interactions", () => {
  it("rests without a pose and distinguishes attention, success and caution", () => {
    expect(expression(reactionFor("idle"), 0, 0)).toBeUndefined();
    expect(expression(reactionFor("syncing"), 0, 0)?.nod).toBeGreaterThan(0);
    expect(expression(reactionFor("greeting"), 0, 0)?.wave).toBe(1);
    expect(expression(reactionFor("celebrate"), 0, 0)?.smile).toBeGreaterThan(.8);
    expect(expression(reactionFor("danger"), 0, 0)?.worry).toBeGreaterThan(.5);
    expect(expression(reactionFor("sleep"), 0, 0)?.blink).toBeGreaterThan(.9);
    expect(expression("watch", -.6, .4)).toMatchObject({ lookX: -.6, lookY: .4 });
  });
  it("eases from the last rendered expression and opens the eyes after a blink", () => {
    expect(transition({wave:1}, {lens:1}, .5)).toMatchObject({wave:.5, lens:.5});
    expect(transition({wave:.5}, undefined, 1)).toBeUndefined();
    expect([0,70,200].map(blinkAt)).toEqual([0,.94,0]);
    expect(blinkAt(150)).toBeLessThan(blinkAt(50));
  });
  it("moves from the cheek gesture to inspection without resetting the arm", () => {
    const thinking = expression("thinking", 0, 0);
    expect(thinking).toMatchObject({ think: 1 });
    expect(thinking?.lens).toBeUndefined();
    expect(transition(thinking, expression("inspect", 0, 0), .5)).toMatchObject({ think: .5, lens: .5 });
    expect(transition(thinking, undefined, 1)).toBeUndefined();
  });
  it("tracks far corners without reversing vertical gaze or saturating both axes", () => {
    expect(gazeAt(0, -480, 100).y).toBe(1);
    expect(gazeAt(-640, 480, 100)).toEqual({ x: -.8125, y: -.625 });
    expect(gazeAt(2200, 100, 100).x).toBe(1);
    expect(gazeAt(1, 1, 100).x).toBe(0);
  });
  it("alternates a stretch with a turn without changing the user rotation", () => {
    expect(idleAt(23150, 0)).toMatchObject({ wave: 1, smile: .88 });
    expect(idleAt(15300, 1)?.wave).toBeGreaterThan(0);
    const turn = idleAt(22500, 1);
    expect(turn?.turn).toBe(31);
    expect(transition(turn, undefined, .5)?.turn).toBe(15.5);
    for (const variant of [0, 1]) expect(idleAt(25100, variant)).toBeUndefined();
  });
  it("rests between glances, gathered sleeves and a sleepy cheek rest", () => {
    for (const ms of [0, 6000, 7700, 14100, 16960, 30100, 31780, 40000, 43060, 49000]) {
      expect(idleAt(ms)).toBeUndefined();
    }
    expect(idleAt(6900)?.lookX).toBeGreaterThan(0);
    expect(idleAt(31000)?.lookX).toBeLessThan(0);
    expect(idleAt(15300)).toMatchObject({ fold: 1 });
    expect(idleAt(41300)).toMatchObject({ cheek: 1, blink: .91 });
    expect(idleAt(41300)?.lens).toBeUndefined();
  });
  it("releases idle hands smoothly when a reaction interrupts", () => {
    expect(transition(idleAt(15300), expression("greeting", 0, 0), .5))
      .toMatchObject({ fold: .5, wave: .5 });
    expect(transition(idleAt(41300), expression("inspect", 0, 0), .5))
      .toMatchObject({ cheek: .5, lens: .5 });
  });
  it("recognizes common commit titles without guessing the outcome", () => {
    expect(discovery("fix(ui): clipping")).toBe("foundFix");
    expect(discovery("Merge branch 'work'")).toBe("foundMerge");
    expect(discovery("新增标签")).toBe("foundFeature");
    expect(discovery("fixture changes")).toBe("foundClue");
  });
  it("turns toward the destination and lands on both feet", () => {
    const a = { x: 31, y: 92 }, b = { x: 579, y: 77 };
    expect(walkFrame(a,b,0)).toMatchObject(a);
    expect(walkFrame(a,b,.5).yaw).toBeGreaterThan(0);
    expect(walkFrame(b,a,.5).yaw).toBeLessThan(0);
    expect(walkFrame(a,b,1).step).toBeCloseTo(0);
    expect(walkFrame(a,b,1)).toMatchObject(b);
    expect(walkFrame(a,a,.5)).toMatchObject({ ...a, step: 0 });
  });
  it("keeps the whole figure inside even after an offscreen drop", () => {
    expect(fit({ x: -15, y: 940 }, 800, 600)).toEqual({ x: 0, y: 488 });
    expect(fit({ x: 990, y: -120 }, 800, 600)).toEqual({ x: 713, y: 0 });
  });
});
