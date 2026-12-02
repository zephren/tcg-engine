import { describe, expect, it } from "bun:test";
import { nextMulberry32, normalizeSeed, shuffleArray } from "../src";

describe("rng", () => {
  it("produces identical sequences for the same seed", () => {
    let s1 = normalizeSeed(12345);
    let s2 = normalizeSeed(12345);
    const seq1: number[] = [];
    const seq2: number[] = [];

    for (let i = 0; i < 10; i += 1) {
      const r1 = nextMulberry32(s1);
      const r2 = nextMulberry32(s2);
      seq1.push(r1.value);
      seq2.push(r2.value);
      s1 = r1.nextState;
      s2 = r2.nextState;
    }

    expect(seq1).toEqual(seq2);
    for (const v of seq1) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("shuffles arrays deterministically and preserves all elements", () => {
    const base = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const r1 = shuffleArray([...base], 42);
    const r2 = shuffleArray([...base], 42);
    const r3 = shuffleArray([...base], 99);

    expect(r1.items).toEqual(r2.items);
    expect(r1.nextState).toBe(r2.nextState);
    expect(r1.items).not.toEqual(r3.items);
    expect([...r1.items].sort((a, b) => a - b)).toEqual(base);
  });
});
