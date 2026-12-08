import { beforeEach, describe, expect, it } from "vitest";
import {
  FoldIndex,
  addExpanded,
  clearExpanded,
  expandedFor,
  foldRange,
  jumpPlan,
  mustFullReload,
  type FoldInfo,
} from "./folds.ts";

const fold = (members: string[]): FoldInfo => ({ count: members.length, members, oldest: 100, newest: 200 });

describe("FoldIndex", () => {
  it("maps every member to its fold row", () => {
    const idx = new FoldIndex();
    idx.add(3, fold(["a1", "a2", "a3"]));
    idx.add(9, fold(["b1", "b2", "b3", "b4"]));
    expect(["a1", "a2", "a3"].map((o) => idx.rowOfMember(o))).toEqual([3, 3, 3]);
    expect(["b1", "b2", "b3", "b4"].map((o) => idx.rowOfMember(o))).toEqual([9, 9, 9, 9]);
    expect(idx.rowOfMember("zz")).toBeUndefined();
  });

  it("clear() empties it", () => {
    const idx = new FoldIndex();
    idx.add(0, fold(["a1", "a2", "a3"]));
    idx.clear();
    expect(idx.rowOfMember("a1")).toBeUndefined();
    expect(idx.rowOfMember("a3")).toBeUndefined();
  });
});

describe("expanded sets", () => {
  beforeEach(() => {
    clearExpanded("/r1");
    clearExpanded("/r2");
  });

  it("are empty for a repo nothing was expanded in", () => {
    expect(expandedFor("/r1")).toEqual([]);
  });

  it("are per repo", () => {
    addExpanded("/r1", ["a1", "a2"]);
    addExpanded("/r2", ["b1"]);
    expect(expandedFor("/r1")).toEqual(["a1", "a2"]);
    expect(expandedFor("/r2")).toEqual(["b1"]);
    clearExpanded("/r1");
    expect(expandedFor("/r1")).toEqual([]);
    expect(expandedFor("/r2")).toEqual(["b1"]);
  });

  it("dedup", () => {
    addExpanded("/r1", ["a1", "a2"]);
    addExpanded("/r1", ["a2", "a3", "a1"]);
    expect(expandedFor("/r1").sort()).toEqual(["a1", "a2", "a3"]);
  });
});

describe("mustFullReload", () => {
  // `loaded` is what the rows were streamed with (the done batch's fold + the
  // baseline HEAD/refSig); `cur` is the latest graph_fast_refresh snapshot.
  const off = { fold: false, head: "h1", refSig: "s1" };
  const on = { fold: true, head: "h1", refSig: "s1" };
  it.each([
    ["focus off, nothing changed", off, off, false],
    ["focus off, head changed", off, { ...off, head: "h2" }, false],
    ["focus off, refs changed", off, { ...off, refSig: "s2" }, false],
    ["focus on, nothing changed", on, on, false],
    ["focus on, head changed", on, { ...on, head: "h2" }, true],
    ["focus on, refs changed", on, { ...on, refSig: "s2" }, true],
    ["focus on, both changed", on, { ...on, head: "h2", refSig: "s2" }, true],
    // Another window toggled Focus for this repo: the rows no longer match
    // what a walk would produce, even with HEAD and refs untouched.
    ["loaded unfolded, focus turned on elsewhere", off, on, true],
    ["loaded folded, focus turned off elsewhere", on, off, true],
    ["loaded unfolded, focus on elsewhere + head moved", off, { ...on, head: "h2" }, true],
  ] as const)("%s", (_name, loaded, cur, want) => {
    expect(mustFullReload(loaded, cur)).toBe(want);
  });
});

describe("jumpPlan", () => {
  // Rows: 0 = tip, 1 = fold of [m1, m2, m3] (its row oid is m1), 2 = root.
  const oids = ["tip", "m1", "root"];
  const rowOf = (oid: string) => oids.indexOf(oid);
  const idx = new FoldIndex();
  idx.add(1, fold(["m1", "m2", "m3"]));

  it("goToOid_into_fold_requests_expand_then_reselects", () => {
    expect(jumpPlan("m2", rowOf, idx)).toEqual({ kind: "expand", row: 1 });
  });

  it("expands for the fold's first member even though it is the fold row's oid", () => {
    // oids[1] === "m1", but row 1 is the fold, not that commit.
    expect(jumpPlan("m1", rowOf, idx)).toEqual({ kind: "expand", row: 1 });
  });

  it("lands on an ordinary row", () => {
    expect(jumpPlan("root", rowOf, idx)).toEqual({ kind: "row", row: 2 });
  });

  it("reports a commit that is neither a row nor folded as missing", () => {
    expect(jumpPlan("nope", rowOf, idx)).toEqual({ kind: "missing" });
  });
});

describe("FoldIndex.findMember", () => {
  const a = "abc1234".padEnd(40, "0"), b = "abd9999".padEnd(40, "1");
  const idx = new FoldIndex();
  idx.add(4, { count: 2, members: [a, b], oldest: 1, newest: 2 });

  it("resolves a full oid or a unique-enough prefix to the member's full oid", () => {
    expect(idx.findMember(a)).toBe(a);
    expect(idx.findMember("abd9999")).toBe(b);
  });

  it("returns undefined for no match", () => {
    expect(idx.findMember("fff0000")).toBeUndefined();
  });
});

describe("foldRange", () => {
  it("formats oldest → from and newest → to, in the given locale", () => {
    const info: FoldInfo = { count: 3, members: ["a", "b", "c"], oldest: Date.UTC(2026, 2, 3, 12) / 1000, newest: Date.UTC(2026, 2, 20, 12) / 1000 };
    expect(foldRange(info, "en")).toEqual({ from: "Mar 3, 2026", to: "Mar 20, 2026" });
    expect(foldRange(info, "zh").from).toContain("2026");
  });
});
