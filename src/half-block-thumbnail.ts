/**
 * Half-block thumbnail rendering.
 *
 * Renders an image into ordinary text cells using the upper-half-block glyph:
 * the foreground colour carries the top pixel of the cell, the background
 * colour carries the bottom pixel. Two image rows therefore fit into one
 * terminal row, which matches the roughly 1:2 aspect ratio of a terminal cell.
 *
 * Unlike Sixel or Kitty output these lines are plain cells. Terminal
 * multiplexers do not store them as image objects, so nothing has to be
 * re-transmitted when the pane is repainted, and the TUI's differential
 * renderer can diff them away entirely while they are unchanged.
 *
 * Every escape sequence emitted here is generated from clamped numeric channel
 * values, so converter output can never inject terminal control sequences.
 */

const UPPER_HALF_BLOCK = "▀";
const RESET = "\x1b[0m";

/** Upper bound on thumbnail width in cells. */
export const MAX_THUMBNAIL_COLUMNS = 120;
/** Upper bound on thumbnail height in cells. */
export const MAX_THUMBNAIL_ROWS = 40;

export interface ThumbnailPixelSize {
  widthPx: number;
  heightPx: number;
}

export interface HalfBlockThumbnail {
  lines: string[];
  columns: number;
  rows: number;
}

function clampChannel(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(255, Math.trunc(value)));
}

/**
 * Pick the pixel grid for a thumbnail: one pixel per cell horizontally and two
 * pixels per cell vertically, preserving the source aspect ratio and staying
 * inside the column and row bounds.
 */
export function calculateThumbnailPixelSize(
  sourceWidthPx: number,
  sourceHeightPx: number,
  maxColumns: number,
): ThumbnailPixelSize {
  const safeSourceWidth = Math.max(1, Math.trunc(sourceWidthPx));
  const safeSourceHeight = Math.max(1, Math.trunc(sourceHeightPx));
  const columns = Math.max(1, Math.min(Math.trunc(maxColumns), MAX_THUMBNAIL_COLUMNS));

  let widthPx = columns;
  let heightPx = Math.max(1, Math.round((widthPx * safeSourceHeight) / safeSourceWidth));

  const maxHeightPx = MAX_THUMBNAIL_ROWS * 2;
  if (heightPx > maxHeightPx) {
    heightPx = maxHeightPx;
    widthPx = Math.max(1, Math.round((heightPx * safeSourceWidth) / safeSourceHeight));
  }

  // Round the pixel height up to a whole number of cells.
  if (heightPx % 2 !== 0) {
    heightPx += 1;
  }

  return { widthPx, heightPx };
}

function packedPixel(rgb: Uint8Array, widthPx: number, x: number, y: number): number {
  const offset = (y * widthPx + x) * 3;
  return (
    (clampChannel(rgb[offset]) << 16) |
    (clampChannel(rgb[offset + 1]) << 8) |
    clampChannel(rgb[offset + 2])
  );
}

function foregroundSequence(color: number): string {
  return `\x1b[38;2;${(color >> 16) & 0xff};${(color >> 8) & 0xff};${color & 0xff}m`;
}

function backgroundSequence(color: number): string {
  return `\x1b[48;2;${(color >> 16) & 0xff};${(color >> 8) & 0xff};${color & 0xff}m`;
}

/**
 * Render packed 8-bit RGB pixels into half-block lines.
 *
 * Colour sequences are only emitted when the colour actually changes, which
 * keeps flat regions such as screenshot backgrounds cheap.
 */
export function renderHalfBlockThumbnail(
  rgb: Uint8Array,
  widthPx: number,
  heightPx: number,
): HalfBlockThumbnail {
  const columns = Math.max(0, Math.trunc(widthPx));
  const pixelRows = Math.max(0, Math.trunc(heightPx));
  const expectedBytes = columns * pixelRows * 3;
  if (columns === 0 || pixelRows === 0 || rgb.length < expectedBytes) {
    return { lines: [], columns: 0, rows: 0 };
  }

  const lines: string[] = [];
  for (let topY = 0; topY + 1 < pixelRows || (pixelRows % 2 === 1 && topY < pixelRows); topY += 2) {
    const bottomY = Math.min(topY + 1, pixelRows - 1);
    let line = "";
    let lastForeground = -1;
    let lastBackground = -1;

    for (let x = 0; x < columns; x += 1) {
      const foreground = packedPixel(rgb, columns, x, topY);
      const background = packedPixel(rgb, columns, x, bottomY);

      if (foreground !== lastForeground) {
        line += foregroundSequence(foreground);
        lastForeground = foreground;
      }
      if (background !== lastBackground) {
        line += backgroundSequence(background);
        lastBackground = background;
      }

      line += UPPER_HALF_BLOCK;
    }

    lines.push(`${line}${RESET}`);
  }

  return { lines, columns, rows: lines.length };
}
