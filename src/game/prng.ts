/**
 * Deterministic 32-bit Mulberry32 PRNG for reproducible physics scatter,
 * fatigue angular error cones, deflection bounces, and card thresholds.
 */
export class Mulberry32 {
  private state: number;

  constructor(seed = 0x51a7c0de) {
    this.state = seed >>> 0;
  }

  public getState(): number {
    return this.state >>> 0;
  }

  public setState(seed: number): void {
    this.state = seed >>> 0;
  }

  public next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  public int(min: number, maxInclusive: number): number {
    return Math.floor(this.range(min, maxInclusive + 1));
  }
}
