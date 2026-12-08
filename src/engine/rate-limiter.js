// @ts-check
// Token-bucket bandwidth limiter (supports live per-job + global limits) and real sliding-window speed meter.

export class TokenBucketLimiter {
  /**
   * @param {number} [bytesPerSec]  0 = unlimited
   */
  constructor(bytesPerSec = 0) {
    this._limitBps = Math.max(0, Number(bytesPerSec) || 0);
    this._tokens = this._limitBps;
    this._lastRefillMs = Date.now();
    /** @type {Array<() => void>} */
    this._wakeups = [];
  }

  /** @returns {number} */
  getLimit() {
    return this._limitBps;
  }

  /**
   * Adjust bandwidth cap live (`0` disables throttling immediately and wakes waiting workers).
   * @param {number} bytesPerSec
   */
  setLimit(bytesPerSec) {
    const next = Math.max(0, Number(bytesPerSec) || 0);
    this._limitBps = next;
    this._lastRefillMs = Date.now();
    this._tokens = next > 0 ? Math.min(this._tokens, next) : 0;
    for (const wake of this._wakeups.splice(0)) wake();
  }

  _refill() {
    if (this._limitBps <= 0) return;
    const now = Date.now();
    const dtSec = Math.max(0, (now - this._lastRefillMs) / 1000);
    this._lastRefillMs = now;
    // Allow burst up to 1 second of tokens (or 256 KB minimum so chunks don't deadlock)
    const capacity = Math.max(this._limitBps, 256 * 1024);
    this._tokens = Math.min(capacity, this._tokens + dtSec * this._limitBps);
  }

  /**
   * Consume `bytes` tokens, waiting smoothly if the bucket is depleted.
   * Honors `signal` so pause/cancel aborts wait immediately.
   * @param {number} bytes
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  async consume(bytes, signal) {
    let remaining = Math.max(0, Number(bytes) || 0);
    while (remaining > 0 && this._limitBps > 0) {
      if (signal?.aborted) throw new Error('Aborted');
      this._refill();
      if (this._tokens >= remaining) {
        this._tokens -= remaining;
        return;
      }
      if (this._tokens > 0) {
        remaining -= this._tokens;
        this._tokens = 0;
      }
      const waitMs = Math.max(10, Math.min(250, Math.ceil((remaining / this._limitBps) * 1000)));
      await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          cleanup();
          reject(new Error('Aborted'));
        };
        const wake = () => {
          clearTimeout(timer);
          cleanup();
          resolve(undefined);
        };
        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort);
          const idx = this._wakeups.indexOf(wake);
          if (idx !== -1) this._wakeups.splice(idx, 1);
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve(undefined);
        }, waitMs);
        this._wakeups.push(wake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

/**
 * Composite limiter enforcing BOTH a global limiter and a per-job limiter simultaneously.
 * @param {TokenBucketLimiter | null} globalLimiter
 * @param {TokenBucketLimiter | null} jobLimiter
 * @param {number} bytes
 * @param {AbortSignal} [signal]
 */
export async function consumeDualLimits(globalLimiter, jobLimiter, bytes, signal) {
  if (globalLimiter && globalLimiter.getLimit() > 0) {
    await globalLimiter.consume(bytes, signal);
  }
  if (jobLimiter && jobLimiter.getLimit() > 0) {
    await jobLimiter.consume(bytes, signal);
  }
}

/**
 * Sliding-window throughput meter measuring real bytes/sec over the last `windowMs`.
 */
export class SpeedMeter {
  /** @param {number} [windowMs] */
  constructor(windowMs = 3000) {
    this._windowMs = Math.max(500, windowMs);
    /** @type {Array<{ ts: number, bytes: number }>} */
    this._samples = [];
  }

  /** @param {number} bytes */
  record(bytes) {
    if (bytes <= 0) return;
    const now = Date.now();
    this._samples.push({ ts: now, bytes });
    this._prune(now);
  }

  /** @param {number} now */
  _prune(now) {
    const cutoff = now - this._windowMs;
    while (this._samples.length > 0 && this._samples[0].ts < cutoff) {
      this._samples.shift();
    }
  }

  /** @returns {number} real throughput in bytes/sec */
  getBytesPerSec() {
    const now = Date.now();
    this._prune(now);
    if (this._samples.length === 0) return 0;
    let total = 0;
    for (const s of this._samples) total += s.bytes;
    const spanMs = Math.max(250, now - this._samples[0].ts);
    return Math.round((total * 1000) / spanMs);
  }

  reset() {
    this._samples.length = 0;
  }
}
