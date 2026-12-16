import { randomFillSync, randomInt } from "crypto";

/** Cryptographically secure random integer in [0, maxExclusive). */
export function secureRandomInt(maxExclusive: number): number {
  return randomInt(maxExclusive);
}

const POOL_BYTES = 8192;
const pool = Buffer.alloc(POOL_BYTES);
let poolAt = POOL_BYTES;

/** Cryptographically secure random number in [0, 1) — Math.random's drop-in for game draws (one draw
 * can need hundreds, so the random bytes are fetched in blocks). */
export function secureRandom(): number {
  if (poolAt + 7 > POOL_BYTES) {
    randomFillSync(pool);
    poolAt = 0;
  }
  const n = pool.readUIntBE(poolAt, 6) * 32 + (pool[poolAt + 6] & 31); // 53 bits
  poolAt += 7;
  return n / 2 ** 53;
}
