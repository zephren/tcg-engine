/**
 * Deterministic, serializable Mulberry32 PRNG.
 * All randomness in the card engine advances `state.rngState` directly so
 * matches are 100% reproducible, replayable, and `structuredClone`-safe.
 */

export interface RngStepResult {
  /** Random floating-point number in [0, 1). */
  value: number;
  /** Next 32-bit unsigned integer seed to store in `state.rngState`. */
  nextState: number;
}

/**
 * Normalizes any numeric seed into an unsigned 32-bit integer.
 */
export function normalizeSeed(seed: number): number {
  return seed >>> 0;
}

/**
 * Advances a Mulberry32 state by one step and returns `[value, nextState]`.
 */
export function nextMulberry32(rngState: number): RngStepResult {
  const nextState = (rngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

/**
 * Deterministically shuffles `items` in-place using Fisher-Yates and Mulberry32.
 * Returns the shuffled array and the updated `rngState`.
 */
export function shuffleArray<T>(
  items: T[],
  rngState: number,
): { items: T[]; nextState: number } {
  let state = normalizeSeed(rngState);
  for (let i = items.length - 1; i > 0; i -= 1) {
    const step = nextMulberry32(state);
    state = step.nextState;
    const j = Math.floor(step.value * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return { items, nextState: state };
}
