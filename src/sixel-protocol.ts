const SIXEL_IMAGE_LINE_MARKER = "\x1b_Gm=0;\x1b\\";
const KITTY_IMAGE_LINE_MARKER = "\x1b_G";
const ITERM_IMAGE_LINE_MARKER = "\x1b]1337;File=";
const SIXEL_DCS_PREFIX = "\x1bP";
const STRING_TERMINATOR = "\x1b\\";
const MAX_IMAGE_ROWS = 80;

function sanitizeRows(rows: number): number {
  return Math.max(1, Math.min(Math.trunc(rows), MAX_IMAGE_ROWS));
}

function normalizeSixelOutput(value: string): string {
  return value.replace(/\r?\n/g, "").replace(/\s+$/g, "");
}

function containsNonPrintableAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit > 0x7e) {
      return true;
    }
  }
  return false;
}

/**
 * Normalize converter output into exactly one Sixel DCS sequence. The payload
 * is restricted to printable 7-bit bytes so malformed converter output cannot
 * terminate the image early and inject another terminal control sequence.
 */
export function ensureCompleteSixelSequence(sequence: string): string {
  const normalized = normalizeSixelOutput(sequence);
  if (normalized.length === 0) {
    return "";
  }

  const hasDcsPrefix = normalized.startsWith(SIXEL_DCS_PREFIX);
  const hasStringTerminator = normalized.endsWith(STRING_TERMINATOR);
  let payload = normalized;

  if (hasDcsPrefix) {
    payload = payload.slice(SIXEL_DCS_PREFIX.length);
    if (hasStringTerminator) {
      payload = payload.slice(0, -STRING_TERMINATOR.length);
    }

    const sixelIntroducerIndex = payload.indexOf("q");
    const dcsParameters = payload.slice(0, sixelIntroducerIndex);
    if (sixelIntroducerIndex < 0 || !/^[0-9;?]*$/.test(dcsParameters)) {
      return "";
    }
  } else {
    payload = payload.startsWith("q") ? payload : `q${payload}`;
  }

  if (containsNonPrintableAscii(payload)) {
    return "";
  }

  return `${SIXEL_DCS_PREFIX}${payload}${STRING_TERMINATOR}`;
}

/**
 * The rows reserved above the image are rendered as a single space rather than
 * an empty string.
 *
 * A terminal multiplexer keeps a Sixel image alive until something writes to a
 * line the image covers. The reserved rows are the only lines the TUI owns
 * inside the painted area, and the painted height is usually smaller than the
 * reserved height, so the image never reaches the marker line. If those rows
 * render as "" they stay byte-identical when the preview closes, the
 * differential renderer never repaints them, and the multiplexer keeps an
 * orphaned image that it re-transmits on every later repaint. A space makes the
 * rows change when the preview goes away, which releases the image.
 */
export function buildSixelRenderLines(sequence: string, rows: number): string[] {
  const safeRows = sanitizeRows(rows);
  const completeSequence = ensureCompleteSixelSequence(sequence);
  if (completeSequence.length === 0) {
    return [];
  }

  const lines = Array.from({ length: Math.max(0, safeRows - 1) }, () => " ");
  const moveUp = safeRows > 1 ? `\x1b[${safeRows - 1}A` : "";
  return [...lines, `${SIXEL_IMAGE_LINE_MARKER}${moveUp}${completeSequence}`];
}

export function isInlineImageProtocolLine(line: string): boolean {
  return (
    line.includes(SIXEL_IMAGE_LINE_MARKER) ||
    line.includes(KITTY_IMAGE_LINE_MARKER) ||
    line.includes(ITERM_IMAGE_LINE_MARKER) ||
    line.includes(SIXEL_DCS_PREFIX)
  );
}
