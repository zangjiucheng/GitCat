import { beforeEach, describe, expect, it } from "vitest";
import {
  FoldIndex,
  addExpanded,
  clearExpanded,
  commitsIn,
  expandReselect,
  expandedFor,
  foldRange,
  jumpPlan,
  mustFullReload,
  resolveReselect,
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

describe("expandReselect", () => {
  // Expanding fold row 4 (its run's newest member is "m1"), stream seq 7.
  const r = 4, first = "m1", after = 7;
  const none = { row: -1, oid: null, isFold: false };

  it("a goToOid jump already owns the reselect", () => {
    const jump = { oid: "m2", after: 6 };
    expect(expandReselect(jump, { row: r, oid: "m1", isFold: true }, r, first, after)).toBe(jump);
  });

  it("expanding the selected fold selects the run's newest commit, without scrolling", () => {
    expect(expandReselect(null, { row: r, oid: "m1", isFold: true }, r, first, after)).toEqual({ oid: "m1", after, center: false });
  });

  it("a reselect left by a reload still streaming does not win over the fold being expanded", () => {
    // F4: the in-flight reload's {sha} used to block this, so the expanded graph
    // re-selected and centred the OLD commit, scrolling away from the run.
    expect(expandReselect({ sha: "abc1234" }, { row: r, oid: "m1", isFold: true }, r, first, after)).toEqual({
      oid: "m1",
      after,
      center: false,
    });
    expect(expandReselect({ sha: "abc1234" }, { row: 2, oid: "c2", isFold: false }, r, first, after)).toEqual({
      oid: "c2",
      after,
      center: false,
    });
  });

  it("keeps another selected commit by oid, without scrolling", () => {
    expect(expandReselect(null, { row: 2, oid: "c2", isFold: false }, r, first, after)).toEqual({ oid: "c2", after, center: false });
  });

  it("keeps another selected fold as a fold", () => {
    expect(expandReselect(null, { row: 9, oid: "f1", isFold: true }, r, first, after)).toEqual({
      oid: "f1",
      after,
      center: false,
      fold: true,
    });
  });

  it("with nothing selected, a pending reload reselect stays but no longer scrolls", () => {
    expect(expandReselect({ sha: "abc1234" }, none, r, first, after)).toEqual({ sha: "abc1234", center: false });
    expect(expandReselect({ workdir: true }, { ...none, row: -2 }, r, first, after)).toEqual({ workdir: true, center: false });
    expect(expandReselect(null, none, r, first, after)).toBeNull();
  });
});

describe("resolveReselect", () => {
  // Rows: 0 = tip, 1 = fold [m1, m2, m3] (row oid m1), 2 = root.
  const f = fold(["m1", "m2", "m3"]);
  const oids = ["tip", "m1", "root"];
  const rows = [{ sha: "tip0000" }, { sha: "", fold: f }, { sha: "root000" }];
  const idx = new FoldIndex();
  idx.add(1, f);

  it("an {oid} target lands on that commit's own row, centred unless told not to", () => {
    expect(resolveReselect({ oid: "root", after: 1 }, oids, rows, idx)).toEqual({ kind: "row", row: 2, center: true });
    expect(resolveReselect({ oid: "root", after: 1, center: false }, oids, rows, idx)).toEqual({ kind: "row", row: 2, center: false });
  });

  it("an {oid} commit target never lands on a fold row that happens to share its oid", () => {
    expect(resolveReselect({ oid: "m1", after: 1 }, oids, rows, idx)).toEqual({ kind: "none" });
  });

  it("a {fold} target re-selects the fold that holds that oid (F5)", () => {
    expect(resolveReselect({ oid: "m1", after: 1, fold: true }, oids, rows, idx)).toEqual({ kind: "row", row: 1, center: true });
  });

  it("a {fold} target follows its run when a new commit made the old tip the fold's first member", () => {
    // The fold was [m1, m2, m3] (row oid m1); now it is [old, m1, m2, m3].
    const g = fold(["old", "m1", "m2", "m3"]);
    const i2 = new FoldIndex();
    i2.add(1, g);
    expect(resolveReselect({ oid: "m1", after: 1, fold: true }, ["new", "old", "root"], [{ sha: "new0000" }, { sha: "", fold: g }, { sha: "root000" }], i2)).toEqual({
      kind: "row",
      row: 1,
      center: true,
    });
  });

  it("a {fold} target whose commits are no longer folded can't be restored", () => {
    expect(resolveReselect({ oid: "zz", after: 1, fold: true }, oids, rows, idx)).toEqual({ kind: "none" });
  });

  it("a {sha} target finds its row; center:false is honoured", () => {
    expect(resolveReselect({ sha: "root000" }, oids, rows, idx)).toEqual({ kind: "row", row: 2, center: true });
    expect(resolveReselect({ sha: "root000", center: false }, oids, rows, idx)).toEqual({ kind: "row", row: 2, center: false });
    expect(resolveReselect({ sha: "gone000" }, oids, rows, idx)).toEqual({ kind: "none" });
  });

  it("{workdir} re-opens the working-tree row", () => {
    expect(resolveReselect({ workdir: true }, oids, rows, idx)).toEqual({ kind: "workdir" });
  });
});

describe("commitsIn", () => {
  it("counts a plain row as one commit and a fold row as its count", () => {
    expect(commitsIn([])).toBe(0);
    expect(commitsIn([{ fold: null }, {}, { fold: null }])).toBe(3);
    // F7: focus mode used to report rows, so 3 rows here read as "3 commits".
    expect(commitsIn([{ fold: null }, { fold: { count: 2000, members: [], oldest: 0, newest: 0 } }, {}])).toBe(2002);
  });
});
