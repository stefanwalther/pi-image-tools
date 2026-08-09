import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

import {
  detectCapabilities,
  getCapabilities,
  resetCapabilitiesCache,
  setCapabilities,
} from "@earendil-works/pi-tui";

const requireFromHere = createRequire(import.meta.url);
const PI_TUI_VERSION = requireFromHere("@earendil-works/pi-tui/package.json").version;

const EXTENSION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DIST_DIR = join(EXTENSION_ROOT, ".test-warp-dist");
const TSCONFIG_PATH = join(TEST_DIST_DIR, "tsconfig.test.json");
const TSC_SCRIPT = join(EXTENSION_ROOT, "node_modules", "typescript", "bin", "tsc");
const DISABLE_SIXEL_ENV = "PI_IMAGE_TOOLS_DISABLE_SIXEL";
const FORCE_SIXEL_ENV = "PI_IMAGE_TOOLS_FORCE_SIXEL";

const SAMPLE_IMAGE = {
  type: "image",
  // 1x1 transparent PNG.
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=",
  mimeType: "image/png",
};

// Every env var that pi-tui's detectCapabilities() consults across the 0.75.x
// and 0.79.x lines. Cleared in withTerminalEnv so detector assertions are
// deterministic and never inherit the host shell's terminal identity.
const TERMINAL_ENV_KEYS = [
  "TERM_PROGRAM",
  "TERMINAL_EMULATOR",
  "TERM",
  "COLORTERM",
  "KITTY_WINDOW_ID",
  "GHOSTTY_RESOURCES_DIR",
  "WEZTERM_PANE",
  "ITERM_SESSION_ID",
  "TMUX",
  "WARP_SESSION_ID",
  "WARP_TERMINAL_SESSION_UUID",
  "WT_SESSION",
];

const SIXEL_SEQUENCE = "q\"1;1;1;1#0~~";
const WRAPPED_SIXEL_SEQUENCE = "\x1bPq\"1;1;1;1#0~~\x1b\\";

// Capabilities that v0.79.7's detectCapabilities() returns for a Warp terminal
// (TERM_PROGRAM === "warpterminal" || WARP_SESSION_ID || WARP_TERMINAL_SESSION_UUID).
const WARP_CAPS = { images: "kitty", trueColor: true, hyperlinks: true };
// Capabilities returned for any image-capable terminal once tmux wraps it:
// image protocols are unreliable under tmux, so images are forced to null.
const WARP_UNDER_TMUX_CAPS = { images: null, trueColor: true, hyperlinks: false };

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
        exclude: ["../node_modules", "../.test-warp-dist", "../test"],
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

function withEnv(overrides, run) {
  const previous = new Map();

  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return run();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function withTerminalEnv(overrides, run) {
  const cleared = {};
  for (const key of TERMINAL_ENV_KEYS) {
    cleared[key] = undefined;
  }
  return withEnv({ ...cleared, ...overrides }, run);
}

// Runner that records any invocation and then throws. The native image path must
// never invoke a sixel runner, so wiring this in turns an accidental sixel
// fallback into an explicit test failure.
function makeGuardRunner(calls) {
  return () => {
    calls.push("invoked");
    throw new Error("sixel runner must not be invoked on the native image path");
  };
}

function windowsSixelPowerShellRunner(spy) {
  return (script) => {
    spy.push(script);
    if (script.includes("Get-Module -ListAvailable -Name Sixel")) {
      return Promise.resolve({
        ok: true,
        stdout: "Sixel/1.2.3\n",
        stderr: "",
        missingCommand: false,
      });
    }
    return Promise.resolve({
      ok: true,
      stdout: SIXEL_SEQUENCE,
      stderr: "",
      missingCommand: false,
    });
  };
}

/** Stands in for a host that has img2sixel but no ImageMagick. */
function missingImageMagickRunner(spy) {
  return (command, args) => {
    spy.push({ command, args: [...args] });
    const error = new Error(`spawn ${command} ENOENT`);
    error.code = "ENOENT";
    return Promise.resolve({ status: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error });
  };
}

function linuxSixelProcessRunner(spy) {
  const missing = missingImageMagickRunner(spy);
  return (command, args) => {
    if (command === "magick" || command === "convert") {
      return missing(command, args);
    }
    spy.push({ command, args: [...args] });
    if (args[0] === "--version") {
      return Promise.resolve({
        status: 0,
        stdout: Buffer.from("img2sixel 1.10.3\n"),
        stderr: Buffer.alloc(0),
      });
    }
    return Promise.resolve({
      status: 0,
      stdout: Buffer.from(SIXEL_SEQUENCE),
      stderr: Buffer.alloc(0),
    });
  };
}

function darwinSixelProcessRunner(spy) {
  return (command, args) => {
    spy.push({ command, args: [...args] });
    if (command === "tmux") {
      return Promise.resolve({
        status: 0,
        stdout: Buffer.from("RGB,sixel,hyperlinks\n"),
        stderr: Buffer.alloc(0),
      });
    }
    if (args[0] === "-list") {
      return Promise.resolve({
        status: 0,
        stdout: Buffer.from("      SIXEL* SIXEL     rw-   DEC SIXEL Graphics Format\n"),
        stderr: Buffer.alloc(0),
      });
    }
    if (args.at(-1) === "rgb:-") {
      return Promise.resolve({
        status: 0,
        stdout: Buffer.alloc(60 * 60 * 3, 0x20),
        stderr: Buffer.alloc(0),
      });
    }
    return Promise.resolve({
      status: 0,
      stdout: Buffer.from(SIXEL_SEQUENCE),
      stderr: Buffer.alloc(0),
    });
  };
}

compileTestModules();

const imagePreviewModule = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "image-preview.js")).href
);
const { buildPreviewItems } = imagePreviewModule;

// Probe whether the locally-resolved pi-tui supports Warp detection (added in
// 0.79.7). Detector-level assertions remain compatible with older supported
// peer lines, while Warp routing is covered unconditionally below through
// setCapabilities() injection.
const WARP_DETECT_SUPPORTED = withTerminalEnv({ TERM_PROGRAM: "WarpTerminal" }, () => {
  resetCapabilitiesCache();
  return detectCapabilities(() => false).images === "kitty";
});
const warpSkipReason = WARP_DETECT_SUPPORTED
  ? false
  : `locally-resolved @earendil-works/pi-tui ${PI_TUI_VERSION} predates Warp detection (added in 0.79.7); Warp routing is covered via setCapabilities injection. Bump the devDependency to ^0.79.7 to enable end-to-end Warp detector assertions.`;

test.beforeEach(() => {
  resetCapabilitiesCache();
});

test.afterEach(() => {
  resetCapabilitiesCache();
});

test.after(() => {
  resetCapabilitiesCache();
  rmSync(TEST_DIST_DIR, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Scenario 1: Warp terminal -> getCapabilities().images truthy ('kitty') ->
//             shouldAttemptSixelRendering false -> native image path (no sixel).
// ---------------------------------------------------------------------------

test("Warp terminal (kitty graphics) routes to native image path and skips sixel across platforms", async () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    setCapabilities(WARP_CAPS);
    const calls = [];
    const items = await buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform,
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });

    assert.equal(items.length, 1, `${platform}: expected one preview item`);
    assert.equal(items[0].protocol, "native", `${platform}: Warp must use the native path`);
    assert.equal(items[0].data, SAMPLE_IMAGE.data, `${platform}: native item must carry image data`);
    assert.equal(items[0].sixelSequence, undefined, `${platform}: no sixel sequence expected`);
    assert.equal(items[0].warning, undefined, `${platform}: no warning expected on the native path`);
    assert.equal(calls.length, 0, `${platform}: sixel runner must not be invoked`);
  }
});

// ---------------------------------------------------------------------------
// Scenario 2: Warp under tmux -> images disabled (falsy) -> Sixel fallback
//             attempted on all supported platforms when the required converter
//             and, on macOS, verified tmux client support are available.
// ---------------------------------------------------------------------------

test("Warp under tmux falls back to sixel on Windows (images disabled)", async () => {
  setCapabilities(WARP_UNDER_TMUX_CAPS);
  const spy = [];

  const imageMagickSpy = [];
  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: {},
    platform: "win32",
    sixelPowerShellRunner: windowsSixelPowerShellRunner(spy),
    sixelProcessRunner: missingImageMagickRunner(imageMagickSpy),
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
  assert.equal(spy.length, 2, "expected detection then conversion PowerShell calls");
  // Without ImageMagick there is no thumbnail; the transcript degrades to text.
  assert.deepEqual(imageMagickSpy.map(({ command }) => command), ["magick", "convert"]);
  assert.equal(items[0].thumbnail, undefined);
});

test("Warp under tmux falls back to sixel on Linux (images disabled)", async () => {
  setCapabilities(WARP_UNDER_TMUX_CAPS);
  const spy = [];

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: {},
    platform: "linux",
    sixelProcessRunner: linuxSixelProcessRunner(spy),
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
  assert.deepEqual(
    spy.map(({ command }) => command),
    ["img2sixel", "img2sixel", "magick", "convert"],
    "expected img2sixel detection + conversion, then a failed ImageMagick thumbnail probe",
  );
  assert.equal(items[0].thumbnail, undefined);
});

test("Warp under tmux on macOS uses Sixel after verifying client support", async () => {
  setCapabilities(WARP_UNDER_TMUX_CAPS);
  const spy = [];

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { TMUX: "/tmp/tmux" },
    platform: "darwin",
    sixelProcessRunner: darwinSixelProcessRunner(spy),
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
  assert.deepEqual(spy.map(({ command }) => command), ["tmux", "magick", "magick", "magick"]);
  // Sixel stays the confirmation preview; the transcript gets text cells.
  assert.equal(spy.at(-1).args.at(-1), "rgb:-");
  assert.equal(items[0].thumbnail.rows, 30);
});

// ---------------------------------------------------------------------------
// Scenario 3: Existing kitty/iTerm/WezTerm/Ghostty -> native path (regression
//             guard). Driven end-to-end via env vars + cache reset so the full
//             env -> detectCapabilities -> gate -> route chain is exercised.
// ---------------------------------------------------------------------------

test("kitty terminal (KITTY_WINDOW_ID) routes to native image path", async () => {
  const calls = [];
  const items = await withTerminalEnv({ KITTY_WINDOW_ID: "1" }, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "win32",
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(getCapabilities().images, "kitty");
  assert.equal(calls.length, 0);
});

test("Ghostty terminal (GHOSTTY_RESOURCES_DIR) routes to native image path", async () => {
  const calls = [];
  const items = await withTerminalEnv({ GHOSTTY_RESOURCES_DIR: "/ghostty/resources" }, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "win32",
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(getCapabilities().images, "kitty");
  assert.equal(calls.length, 0);
});

test("WezTerm terminal (WEZTERM_PANE) routes to native image path", async () => {
  const calls = [];
  const items = await withTerminalEnv({ WEZTERM_PANE: "0" }, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "win32",
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(getCapabilities().images, "kitty");
  assert.equal(calls.length, 0);
});

test("iTerm terminal (ITERM_SESSION_ID) routes to native image path", async () => {
  const calls = [];
  const items = await withTerminalEnv({ ITERM_SESSION_ID: "p1:0" }, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "win32",
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(getCapabilities().images, "iterm2");
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Scenario 4: Non-image-capable terminal -> sixel fallback path.
// ---------------------------------------------------------------------------

test("non-image-capable terminal falls back to sixel on Windows", async () => {
  const spy = [];
  const items = await withTerminalEnv({}, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "win32",
      sixelPowerShellRunner: windowsSixelPowerShellRunner(spy),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(getCapabilities().images, null);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
  assert.equal(spy.length, 2);
});

test("non-image-capable terminal falls back to sixel on Linux", async () => {
  const spy = [];
  const items = await withTerminalEnv({}, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "linux",
      sixelProcessRunner: linuxSixelProcessRunner(spy),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(getCapabilities().images, null);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
  assert.equal(spy.length, 2);
});

test("non-image-capable terminal on macOS skips sixel and degrades to native without crashing", async () => {
  const calls = [];
  const items = await withTerminalEnv({}, async () => {
    resetCapabilitiesCache();
    return buildPreviewItems([SAMPLE_IMAGE], {
      environment: {},
      platform: "darwin",
      sixelPowerShellRunner: makeGuardRunner(calls),
      sixelProcessRunner: makeGuardRunner(calls),
    });
  });

  assert.equal(items.length, 1);
  assert.equal(getCapabilities().images, null);
  assert.equal(items[0].protocol, "native", "macOS platform gate must skip sixel");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(calls.length, 0);
});

test("FORCE_SIXEL override still routes Warp to sixel even when images are natively supported", async () => {
  setCapabilities(WARP_CAPS);
  const spy = [];

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { [FORCE_SIXEL_ENV]: "1" },
    platform: "win32",
    sixelPowerShellRunner: windowsSixelPowerShellRunner(spy),
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel", "FORCE_SIXEL must override the native Warp path");
  assert.equal(items[0].sixelSequence, WRAPPED_SIXEL_SEQUENCE);
});

test("DISABLE_SIXEL override routes a non-image-capable terminal to native", async () => {
  setCapabilities({ images: null, trueColor: false, hyperlinks: false });
  const calls = [];

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { [DISABLE_SIXEL_ENV]: "1" },
    platform: "win32",
    sixelPowerShellRunner: makeGuardRunner(calls),
    sixelProcessRunner: makeGuardRunner(calls),
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native", "DISABLE_SIXEL must force the native path");
  assert.equal(items[0].sixelSequence, undefined);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Detector characterization: the v0.79.7 Warp detection change itself.
// Gated on the locally-resolved pi-tui supporting Warp; auto-activates once the
// devDependency is bumped to ^0.79.7. Warp routing is already locked in above
// via setCapabilities injection, so these are additive end-to-end guards.
// ---------------------------------------------------------------------------

test(
  "detectCapabilities recognizes Warp via TERM_PROGRAM=warpterminal (kitty graphics)",
  { skip: warpSkipReason },
  () => {
    withTerminalEnv({ TERM_PROGRAM: "WarpTerminal" }, () => {
      resetCapabilitiesCache();
      const caps = detectCapabilities(() => false);
      assert.equal(caps.images, "kitty");
      assert.equal(caps.trueColor, true);
      assert.equal(caps.hyperlinks, true);
    });
  },
);

test(
  "detectCapabilities recognizes Warp via WARP_SESSION_ID (kitty graphics)",
  { skip: warpSkipReason },
  () => {
    withTerminalEnv({ WARP_SESSION_ID: "warp-session-1" }, () => {
      resetCapabilitiesCache();
      const caps = detectCapabilities(() => false);
      assert.equal(caps.images, "kitty");
      assert.equal(caps.trueColor, true);
      assert.equal(caps.hyperlinks, true);
    });
  },
);

test(
  "detectCapabilities recognizes Warp via WARP_TERMINAL_SESSION_UUID (kitty graphics)",
  { skip: warpSkipReason },
  () => {
    withTerminalEnv({ WARP_TERMINAL_SESSION_UUID: "00000000-0000-4000-8000-000000000000" }, () => {
      resetCapabilitiesCache();
      const caps = detectCapabilities(() => false);
      assert.equal(caps.images, "kitty");
      assert.equal(caps.trueColor, true);
      assert.equal(caps.hyperlinks, true);
    });
  },
);

test("detectCapabilities disables images when Warp runs under tmux", () => {
  withTerminalEnv(
    { TERM_PROGRAM: "WarpTerminal", TMUX: "/tmp/tmux-1000/default,1234,0" },
    () => {
      resetCapabilitiesCache();
      const caps = detectCapabilities(() => false);
      assert.equal(caps.images, null, "tmux must disable image protocols even inside Warp");
    },
  );
});

test("detectCapabilities disables images under tmux regardless of outer terminal", () => {
  withTerminalEnv({ TERM_PROGRAM: "WezTerm", TMUX: "/tmp/tmux-1000/default,1234,0" }, () => {
    resetCapabilitiesCache();
    assert.equal(detectCapabilities(() => false).images, null);
  });
});
