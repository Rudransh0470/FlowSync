/**
 * Deterministic Seeded PRNG Utilities (Mulberry32 + FNV-1a Hash)
 *
 * Replaces unseeded Math.random() calls in simulation and ID generation
 * so identical seeds and scenarios produce 100% reproducible results.
 */

export function mulberry32Step(state: number): number {
  let t = (state + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export class SeededRandom {
  private state: number;
  private readonly initialSeed: number;

  constructor(seed: number = 4242) {
    this.initialSeed = seed >>> 0;
    this.state = this.initialSeed;
  }

  public next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public nextInt(minInclusive: number, maxExclusive: number): number {
    if (maxExclusive <= minInclusive) return minInclusive;
    return minInclusive + Math.floor(this.next() * (maxExclusive - minInclusive));
  }

  public chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  public reset(newSeed?: number): void {
    this.state = (newSeed ?? this.initialSeed) >>> 0;
  }
}

/**
 * Order-independent deterministic float in [0, 1) keyed by a base seed and arbitrary keys.
 * Ensures reproducibility regardless of queue length or evaluation order.
 */
export function hashSeededUnit(seed: number, ...keys: Array<string | number>): number {
  let hash = (0x811c9dc5 ^ (seed >>> 0)) >>> 0;

  for (let k = 0; k < keys.length; k++) {
    const str = String(keys[k]);
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  // Mulberry32 finalizer mix
  let t = (hash + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function deterministicEventId(prefix: string, simSecond: number, sequence: number): string {
  return `${prefix}-t${simSecond}-s${sequence}`;
}
