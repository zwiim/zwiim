// One thing run while anyone uses it, shared by all of them: the breathing
// loop every working mark pulses with. Pure, so it is tested without a phone.

/**
 * `use()` starts `start` for its first user and returns that user's let-go;
 * once the last user lets go, the stop `start` returned runs.
 */
export function whileUsed(start: () => () => void): () => () => void {
  let users = 0;
  let stop: (() => void) | null = null;
  return () => {
    if (users++ === 0) stop = start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users > 0) return;
      stop?.();
      stop = null;
    };
  };
}
