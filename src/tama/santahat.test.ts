import { describe, expect, it } from "vitest";
import { santaHat } from "./santahat";

describe("santaHat", () => {
  const hat = santaHat();
  const count = hat.position.length / 3;

  it("is a valid mesh for 16-bit indices", () => {
    expect(count).toBeLessThan(65536);
    expect(hat.normal).toHaveLength(count * 3);
    expect(hat.color).toHaveLength(count * 4);
    expect(hat.index.length % 3).toBe(0);
    expect(Math.max(...hat.index)).toBeLessThan(count);
    expect([...hat.position, ...hat.normal].every(Number.isFinite)).toBe(true);
  });

  it("fits between her fringe and the raised festive camera", () => {
    const y = hat.position.filter((_, i) => i % 3 === 1);
    expect(Math.min(...y)).toBeGreaterThan(3.7); // clear of the eyes
    expect(Math.max(...y)).toBeLessThan(5.3); // see halfH in renderer.ts
  });
});
