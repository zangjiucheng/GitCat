import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerInvite, christmasSeason, rememberTheme, shouldInvite, themeBeforeWinter } from "./season";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});

describe("christmasSeason", () => {
  it("runs from 10 December through 15 January, under one name", () => {
    expect(christmasSeason(day(2026, 12, 9))).toBeNull();
    expect(christmasSeason(day(2026, 12, 10))).toBe("2026");
    expect(christmasSeason(day(2026, 12, 31))).toBe("2026");
    expect(christmasSeason(day(2027, 1, 1))).toBe("2026");
    expect(christmasSeason(day(2027, 1, 15))).toBe("2026");
    expect(christmasSeason(day(2027, 1, 16))).toBeNull();
    expect(christmasSeason(day(2027, 7, 1))).toBeNull();
  });
});

describe("the invitation", () => {
  it("is answered once per season and comes back the next year", () => {
    expect(shouldInvite(day(2026, 11, 30))).toBe(false);
    expect(shouldInvite(day(2026, 12, 20))).toBe(true);
    answerInvite(day(2026, 12, 20));
    expect(shouldInvite(day(2026, 12, 21))).toBe(false);
    expect(shouldInvite(day(2027, 1, 10))).toBe(false);
    expect(shouldInvite(day(2027, 12, 20))).toBe(true);
  });
});

describe("themeBeforeWinter", () => {
  it("defaults to dark, never returns winter, and survives an answered invite", () => {
    expect(themeBeforeWinter()).toBe("dark");
    rememberTheme("system");
    rememberTheme("winter");
    answerInvite(day(2026, 12, 20));
    expect(themeBeforeWinter()).toBe("system");
  });

  it("tolerates corrupt storage", () => {
    localStorage.setItem("gitcat.winter", "null");
    expect(themeBeforeWinter()).toBe("dark");
    localStorage.setItem("gitcat.winter", "{oops");
    expect(shouldInvite(day(2026, 12, 20))).toBe(true);
  });
});
