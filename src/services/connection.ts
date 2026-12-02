// How good a call's connection is, and what happens to messages while it is down. Pure, so it can
// be unit-tested; room.ts does the networking.
//
// Quality is measured without any help from the other phone: every message this phone sends
// comes back to it through the relay, so the time it takes is this phone's own round trip.

export type Quality = 'good' | 'slow' | 'weak';

/** Round trips under this are good; under the next, slow; above it, or none coming back, weak. */
export const GOOD_MS = 600;
export const SLOW_MS = 2000;
/** A message not seen back from the relay after this long counts as a weak connection. */
export const LOST_MS = 6000;

/**
 * Quality from the latest round trips (newest last) and the age of the oldest message still
 * waiting to come back. One slow sample is not enough to call the line slow: the median of the
 * last few is used.
 */
export function qualityFrom(samples: number[], oldestWaitingMs: number | null): Quality {
  if (oldestWaitingMs !== null && oldestWaitingMs > LOST_MS) return 'weak';
  const recent = samples.slice(-5).sort((a, b) => a - b);
  if (!recent.length) return 'good';
  const median = recent[Math.floor(recent.length / 2)];
  return median < GOOD_MS ? 'good' : median < SLOW_MS ? 'slow' : 'weak';
}

/**
 * The other person has gone quiet: in a call their phone says it is there every few seconds, so
 * this long without a sign means their connection dropped.
 */
export const PEER_SILENT_MS = 25000;

/** What was said while the line was down: sent when it is back, oldest first. */
export type Queued<T> = { item: T; at: number };

export const OUTBOX_MAX = 50;
/** Lines older than this when finally sent are marked late: shown, but not read aloud as news. */
export const LATE_MS = 8000;

export function enqueue<T>(box: Queued<T>[], item: T, now: number): Queued<T>[] {
  return [...box, { item, at: now }].slice(-OUTBOX_MAX);
}

/** Everything waiting, each with whether it is now late. */
export function drain<T>(box: Queued<T>[], now: number): { item: T; late: boolean }[] {
  return box.map((q) => ({ item: q.item, late: now - q.at > LATE_MS }));
}

/** Delay before the next reconnection attempt: quick during a call, gentler otherwise. */
export function retryDelay(attempt: number, inCall: boolean): number {
  return Math.min(1000 * 2 ** attempt, inCall ? 3000 : 15000);
}
