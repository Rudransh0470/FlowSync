import { Direction } from '../types/traffic';

/**
 * Deterministic PRNG using Mulberry32 for repeatable, identical traffic arrivals.
 * Guarantees that Fixed-Time and Adaptive control benchmarks receive the exact same traffic feed.
 */
export class DeterministicTrafficArrivals {
  private initialSeed: number;

  constructor(seed = 133742) {
    this.initialSeed = seed;
  }

  private hash(t: number, streamId: number): number {
    let s = (this.initialSeed ^ (t * 2654435761) ^ (streamId * 805447951)) >>> 0;
    s = (s ^ (s >>> 16)) * 0x45d9f3b;
    s = (s ^ (s >>> 16)) * 0x45d9f3b;
    s = s ^ (s >>> 16);
    return (s >>> 0) / 4294967296;
  }

  /**
   * Returns deterministic arrivals for North, South, East, West at second `t`.
   * Simulates realistic Poisson-like traffic bursts, rush hours, and arterial vs cross-street bias.
   */
  getArrivalsAtSecond(
    second: number,
    level: 'light' | 'moderate' | 'rush_hour' | 'incident' = 'moderate'
  ): Record<Direction, number> {
    const streamMap: Record<Direction, number> = {
      north: 101,
      south: 202,
      east: 303,
      west: 404,
    };

    const multiplier = {
      light: 0.5,
      moderate: 1.0,
      rush_hour: 2.2,
      incident: 1.6,
    }[level];

    // Arterial North-South has base arrival rate of 0.22 vehicles/sec
    // Cross-street East-West has base arrival rate of 0.16 vehicles/sec
    // Added sine wave for periodic traffic platoons
    const platoonWave = Math.sin((second / 30) * Math.PI) * 0.08;

    const computeArrival = (dir: Direction, baseRate: number): number => {
      const rand = this.hash(second, streamMap[dir]);
      const effectiveRate = Math.max(0.04, (baseRate + platoonWave) * multiplier);

      if (rand < effectiveRate) {
        // Occasional double arrival (e.g. mini-platoon)
        if (rand < effectiveRate * 0.25) return 2;
        return 1;
      }
      return 0;
    };

    return {
      north: computeArrival('north', 0.22),
      south: computeArrival('south', 0.20),
      east: computeArrival('east', 0.16),
      west: computeArrival('west', 0.14),
    };
  }
}
