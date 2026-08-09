import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { setCapabilities, visibleWidth } from "@earendil-works/pi-tui";

const EXTENSION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DIST_DIR = join(EXTENSION_ROOT, ".test-inline-dist");
const TSCONFIG_PATH = join(TEST_DIST_DIR, "tsconfig.test.json");
const TSC_SCRIPT = join(EXTENSION_ROOT, "node_modules", "typescript", "bin", "tsc");

// 2x2 opaque PNG, large enough for the native image path to compute dimensions.
const SAMPLE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP8z4AATAxIHAQLAB32AQeYfCE1AAAAAElFTkSuQmCC";

const SIXEL_DCS = "\x1bP";
const KITTY_APC = "\x1b_G";

function compileTestModules() {
  rmSync(TEST_DIST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIST_DIR, { recursive: true });
  writeFileSync(
    TSCONFIG_PATH,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: false,
          noCheck: true,
          outDir: TEST_DIST_DIR,
          rootDir: EXTENSION_ROOT,
          skipLibCheck: true,
          resolveJsonModule: true,
        },
        include: ["../index.ts", "../src/**/*.ts"],
        exclude: ["../node_modules", "../.test-inline-dist", "../test"],
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );

  execFileSync(process.execPath, [TSC_SCRIPT, "-p", TSCONFIG_PATH], {
    cwd: EXTENSION_ROOT,
    stdio: "pipe",
  });
}

compileTestModules();

const { renderPreviewLines } = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "inline-user-preview.js")).href
);
const { calculateThumbnailPixelSize, renderHalfBlockThumbnail } = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "half-block-thumbnail.js")).href
);
const { buildSixelRenderLines } = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "sixel-protocol.js")).href
);

test.after(() => {
  rmSync(TEST_DIST_DIR, { recursive: true, force: true });
});

function solidPixels(widthPx, heightPx, value) {
  return Buffer.alloc(widthPx * heightPx * 3, value);
}

// ---------------------------------------------------------------------------
// Half-block thumbnail rendering
// ---------------------------------------------------------------------------

test("thumbnail pixel grid preserves aspect ratio at two pixels per row", () => {
  const size = calculateThumbnailPixelSize(1250, 923, 60);
  assert.equal(size.widthPx, 60);
  // 60 * 923 / 1250 = 44.3 -> 44, already even.
  assert.equal(size.heightPx, 44);
  assert.equal(size.heightPx % 2, 0);
});

test("thumbnail pixel grid clamps very tall images to the row budget", () => {
  const size = calculateThumbnailPixelSize(100, 10_000, 60);
  assert.equal(size.heightPx, 80, "40 rows x 2 pixels");
  assert.ok(size.widthPx >= 1 && size.widthPx <= 60);
});

test("half-block rendering yields one row per two pixel rows at the requested width", () => {
  const thumbnail = renderHalfBlockThumbnail(solidPixels(8, 6, 0x33), 8, 6);
  assert.equal(thumbnail.columns, 8);
  assert.equal(thumbnail.rows, 3);
  assert.equal(thumbnail.lines.length, 3);
  for (const line of thumbnail.lines) {
    assert.equal(visibleWidth(line), 8, "each cell must occupy exactly one column");
  }
});

test("half-block rendering emits no image-protocol sequences", () => {
  const thumbnail = renderHalfBlockThumbnail(solidPixels(12, 8, 0x7f), 12, 8);
  const rendered = thumbnail.lines.join("\n");
  assert.equal(rendered.includes(SIXEL_DCS), false);
  assert.equal(rendered.includes(KITTY_APC), false);
  assert.equal(rendered.includes("\x1b]1337;File="), false);
});

test("half-block rendering repeats colour sequences only when the colour changes", () => {
  const flat = renderHalfBlockThumbnail(solidPixels(40, 2, 0x10), 40, 2);
  const colourSequences = flat.lines[0].match(/\x1b\[[34]8;2;/g) ?? [];
  assert.equal(colourSequences.length, 2, "one foreground and one background run for a flat row");

  const alternating = Buffer.alloc(4 * 2 * 3);
  for (let index = 0; index < 4 * 2; index += 1) {
    alternating.fill(index % 2 === 0 ? 0x00 : 0xff, index * 3, index * 3 + 3);
  }
  const varied = renderHalfBlockThumbnail(alternating, 4, 2);
  const variedSequences = varied.lines[0].match(/\x1b\[[34]8;2;/g) ?? [];
  assert.ok(variedSequences.length > 2, "colour changes must still be emitted");
});

test("half-block rendering rejects truncated pixel buffers", () => {
  const thumbnail = renderHalfBlockThumbnail(Buffer.alloc(10), 8, 6);
  assert.deepEqual(thumbnail, { lines: [], columns: 0, rows: 0 });
});

// ---------------------------------------------------------------------------
// Transcript preview rendering
// ---------------------------------------------------------------------------

test("transcript preview renders the thumbnail and never a resident Sixel image", () => {
  const thumbnail = renderHalfBlockThumbnail(solidPixels(20, 8, 0x55), 20, 8);
  const lines = renderPreviewLines(
    [
      {
        protocol: "sixel",
        mimeType: "image/png",
        rows: 12,
        maxWidthCells: 20,
        sixelSequence: "\x1bPq#0~~\x1b\\",
        thumbnail,
      },
    ],
    80,
  );

  const rendered = lines.join("\n");
  assert.equal(rendered.includes(SIXEL_DCS), false, "no Sixel payload in the transcript");
  assert.equal(rendered.includes(KITTY_APC), false, "no Kitty payload in the transcript");
  for (const line of thumbnail.lines) {
    assert.ok(lines.includes(line));
  }
});

test("transcript preview degrades to text when no thumbnail could be built", () => {
  const lines = renderPreviewLines(
    [
      {
        protocol: "sixel",
        mimeType: "image/png",
        rows: 12,
        maxWidthCells: 20,
        sixelSequence: "\x1bPq#0~~\x1b\\",
      },
    ],
    80,
  );

  const rendered = lines.join("\n");
  assert.equal(rendered.includes(SIXEL_DCS), false);
  assert.match(rendered, /image\/png attached/);
});

test("Sixel reserved rows are writable so the image is released when the preview closes", () => {
  const lines = buildSixelRenderLines("q#0~~", 5);
  assert.equal(lines.length, 5);
  // Empty reserved rows stay byte-identical when the preview disappears, so the
  // differential renderer never repaints them and the multiplexer keeps the
  // image alive forever.
  for (const line of lines.slice(0, -1)) {
    assert.notEqual(line, "", "reserved rows must differ from the blank line that replaces them");
    assert.equal(line, " ");
  }
  assert.ok(lines.at(-1).includes("\x1bP"), "the final row carries the Sixel payload");
});

test("native transcript preview is byte-identical across renders", () => {
  setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  try {
    const item = {
      protocol: "native",
      mimeType: "image/png",
      rows: 4,
      maxWidthCells: 20,
      data: SAMPLE_PNG,
    };

    const first = renderPreviewLines([item], 80);
    const second = renderPreviewLines([item], 80);
    const third = renderPreviewLines([item], 80);

    // A fresh Image instance per render would mint a new Kitty image id, so the
    // TUI diff would delete and re-transmit the payload on every frame.
    assert.deepEqual(second, first);
    assert.deepEqual(third, first);
    assert.ok(first.join("\n").includes(KITTY_APC), "expected a Kitty placement");
  } finally {
    setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  }
});
