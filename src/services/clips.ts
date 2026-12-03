// Listener side of "Speak in my voice" (myvoice.ts): clips arriving for call lines, by the line's
// id, possibly before the line itself is translated. Pure, so it is unit-tested.
export const CLIP_WAIT_MS = 4000;

/** Listener side: clips arriving for call lines, by the line's id. */
export class ClonedClips {
  private arrived = new Map<string, { clip: string; lang: string }>();
  private waiting = new Map<string, (c: { clip: string; lang: string } | null) => void>();

  arrive(ref: string, clip: string, lang: string) {
    const c = { clip, lang };
    const w = this.waiting.get(ref);
    if (w) {
      this.waiting.delete(ref);
      w(c);
      return;
    }
    this.arrived.set(ref, c);
    // only recent lines matter
    if (this.arrived.size > 30) this.arrived.delete(this.arrived.keys().next().value as string);
  }

  wait(ref: string, ms = CLIP_WAIT_MS): Promise<{ clip: string; lang: string } | null> {
    const have = this.arrived.get(ref);
    if (have) {
      this.arrived.delete(ref);
      return Promise.resolve(have);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(ref);
        resolve(null);
      }, ms);
      this.waiting.set(ref, (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
  }
}
