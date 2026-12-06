// A hand or Bluetooth scanner is a keyboard: it types the code very fast
// and presses Enter. Pure and tested in tests/scannerInput.test.ts.

// Keys from a scanner come a few milliseconds apart; a person types far
// slower. A pause longer than this starts over.
export const SCANNER_KEY_GAP_MS = 60;
// Shorter input is not taken for a code.
export const MIN_CODE_LENGTH = 3;

export type WedgeState = { buffer: string; last: number };

export const EMPTY_WEDGE: WedgeState = { buffer: "", last: 0 };

/**
 * One key pressed at `time` (ms). Returns the new state, and the code when
 * Enter ends a fast enough burst of characters.
 */
export function feedKey(state: WedgeState, key: string, time: number): { state: WedgeState; code: string | null } {
  const fast = state.buffer !== "" && time - state.last <= SCANNER_KEY_GAP_MS;
  if (key === "Enter") {
    const code = fast && state.buffer.length >= MIN_CODE_LENGTH ? state.buffer : null;
    return { state: EMPTY_WEDGE, code };
  }
  if (key.length !== 1) return { state, code: null };
  return { state: { buffer: (fast ? state.buffer : "") + key, last: time }, code: null };
}

/** Keys typed into a field belong to that field, not to the scanner. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  return Boolean((target as Element).closest("input, textarea, select, [contenteditable='true']"));
}
