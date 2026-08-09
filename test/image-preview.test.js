import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DIST_DIR = join(EXTENSION_ROOT, ".test-dist");
const TSCONFIG_PATH = join(TEST_DIST_DIR, "tsconfig.test.json");
const TSC_SCRIPT = join(EXTENSION_ROOT, "node_modules", "typescript", "bin", "tsc");
const SAMPLE_IMAGE = {
  type: "image",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=",
  mimeType: "image/png",
};
const DEFAULT_AGENT_ENV = "PI_CODING_AGENT_DIR";
const DISABLE_SIXEL_ENV = "PI_IMAGE_TOOLS_DISABLE_SIXEL";
const FORCE_SIXEL_ENV = "PI_IMAGE_TOOLS_FORCE_SIXEL";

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
        exclude: ["../node_modules", "../.test-dist", "../test"],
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

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "pi-image-tools-test-"));
  const agentDir = join(root, "agent");
  const projectDir = join(root, "project");

  mkdirSync(agentDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });

  return {
    agentDir,
    projectDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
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

compileTestModules();

const imagePreviewModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "image-preview.js")).href);
const terminalWidthModule = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "terminal-image-width.js")).href
);
const imageMimeModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "image-mime.js")).href);
const clipboardModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "clipboard.js")).href);
const recentImagesModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "recent-images.js")).href);
const sixelProtocolModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "sixel-protocol.js")).href);
const inlineUserPreviewModule = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "inline-user-preview.js")).href);
const draftImageConfirmationModule = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "draft-image-confirmation.js")).href
);
const pendingImagesModule = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "pending-images.js")).href
);
const imageToolsExtension = (
  await import(pathToFileURL(join(TEST_DIST_DIR, "src", "index.js")).href)
).default;
const codingAgentModule = await import("@earendil-works/pi-coding-agent");
const tuiModule = await import("@earendil-works/pi-tui");

const {
  buildPreviewItems,
  previewItemsCanRenderVisually,
  registerImagePreviewDisplay,
} = imagePreviewModule;
const { getBase64DecodedByteLength } = await import(pathToFileURL(join(TEST_DIST_DIR, "src", "image-size.js")).href);
const {
  DEFAULT_TERMINAL_IMAGE_WIDTH_CELLS,
  resolveTerminalImageWidthCells,
  setActiveTerminalImageSettingsCwd,
} = terminalWidthModule;
const { extensionToMimeType, mimeTypeToExtension, normalizeMimeType, selectPreferredImageMimeType } = imageMimeModule;
const { hasGraphicalSession, readClipboardImage } = clipboardModule;
const { discoverRecentImages, formatRecentImageLabel, persistImageToRecentCache, loadRecentImage } = recentImagesModule;
const { getErrorMessage, sanitizeTerminalText } = await import(
  pathToFileURL(join(TEST_DIST_DIR, "src", "errors.js")).href
);
const { ensureCompleteSixelSequence } = sixelProtocolModule;
const { registerInlineUserImagePreview } = inlineUserPreviewModule;
const { confirmImagePayloadsBeforeSubmit, confirmPreviewItems } = draftImageConfirmationModule;
const { attachmentMarker, resolvePendingImageSubmission } = pendingImagesModule;
const { InteractiveMode, UserMessageComponent } = codingAgentModule;
const { getCapabilities, setCapabilities } = tuiModule;

const originalCwd = process.cwd();

test.after(() => {
  setActiveTerminalImageSettingsCwd(originalCwd);
  rmSync(TEST_DIST_DIR, { recursive: true, force: true });
});

test("buildPreviewItems honors project terminal.imageWidthCells overrides", async () => {
  const fixture = createFixture();

  try {
    writeJson(join(fixture.agentDir, "settings.json"), {
      terminal: { imageWidthCells: 64 },
    });
    writeJson(join(fixture.projectDir, ".pi", "settings.json"), {
      terminal: { imageWidthCells: 93 },
    });

    const items = await withEnv(
      { [DISABLE_SIXEL_ENV]: "1" },
      () => buildPreviewItems([SAMPLE_IMAGE], {
        cwd: fixture.projectDir,
        agentDir: fixture.agentDir,
      }),
    );

    assert.equal(items.length, 1);
    assert.equal(items[0].protocol, "native");
    assert.equal(items[0].maxWidthCells, 93);
  } finally {
    fixture.cleanup();
  }
});

test("buildPreviewItems uses the active session cwd when no explicit options are passed", async () => {
  const fixture = createFixture();

  try {
    writeJson(join(fixture.projectDir, ".pi", "settings.json"), {
      terminal: { imageWidthCells: 77 },
    });

    const items = await withEnv(
      {
        [DEFAULT_AGENT_ENV]: fixture.agentDir,
        [DISABLE_SIXEL_ENV]: "1",
      },
      () => {
        setActiveTerminalImageSettingsCwd(fixture.projectDir);
        return buildPreviewItems([SAMPLE_IMAGE]);
      },
    );

    assert.equal(items.length, 1);
    assert.equal(items[0].maxWidthCells, 77);
  } finally {
    setActiveTerminalImageSettingsCwd(originalCwd);
    fixture.cleanup();
  }
});

test("resolveTerminalImageWidthCells falls back to the documented default for invalid settings values", () => {
  const fixture = createFixture();

  try {
    writeJson(join(fixture.agentDir, "settings.json"), {
      terminal: { imageWidthCells: "wide" },
    });

    const width = resolveTerminalImageWidthCells({
      cwd: fixture.projectDir,
      agentDir: fixture.agentDir,
    });

    assert.equal(width, DEFAULT_TERMINAL_IMAGE_WIDTH_CELLS);
  } finally {
    fixture.cleanup();
  }
});


test("macOS tmux uses ImageMagick Sixel only when tmux advertises support", async () => {
  const calls = [];
  const runner = async (command, args, options) => {
    calls.push({ command, args: [...args], options });
    if (command === "tmux") {
      return {
        status: 0,
        stdout: Buffer.from("RGB,sixel,hyperlinks\n"),
        stderr: Buffer.alloc(0),
      };
    }
    if (args[0] === "-list") {
      return {
        status: 0,
        stdout: Buffer.from("      SIXEL* SIXEL     rw-   DEC SIXEL Graphics Format\n"),
        stderr: Buffer.alloc(0),
      };
    }
    if (args.at(-1) === "rgb:-") {
      // 60x60 pixels of 8-bit RGB, matching the requested thumbnail grid.
      return {
        status: 0,
        stdout: Buffer.alloc(60 * 60 * 3, 0x40),
        stderr: Buffer.alloc(0),
      };
    }
    return {
      status: 0,
      stdout: Buffer.from("q\"1;1;1;1#0~~"),
      stderr: Buffer.alloc(0),
    };
  };

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { TMUX: "/tmp/tmux", WEZTERM_PANE: "1" },
    platform: "darwin",
    sixelProcessRunner: runner,
    trueColor: true,
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, "\x1bPq\"1;1;1;1#0~~\x1b\\");
  assert.deepEqual(calls.map(({ command }) => command), ["tmux", "magick", "magick", "magick"]);
  assert.deepEqual(calls[0].args, ["display-message", "-p", "#{client_termfeatures}"]);
  assert.equal(calls[0].options.timeout, 15_000);
  assert.deepEqual(calls[1].args, ["-list", "format"]);
  assert.equal(calls[1].options.timeout, 15_000);
  assert.equal(calls[2].args.at(-1), "sixel:-");
  assert.equal(calls[2].args.includes("-resize"), true);
  // The transcript thumbnail is rendered from raw pixels in the same pass.
  assert.equal(calls[3].args.at(-1), "rgb:-");
  assert.equal(calls[3].args.includes("60x60!"), true);
  assert.equal(items[0].thumbnail.columns, 60);
  assert.equal(items[0].thumbnail.rows, 30);
});

test("transcript thumbnail is skipped when the terminal lacks truecolor", async () => {
  const calls = [];
  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { TMUX: "/tmp/tmux", WEZTERM_PANE: "1" },
    platform: "darwin",
    trueColor: false,
    sixelProcessRunner: async (command, args) => {
      calls.push({ command, args: [...args] });
      if (command === "tmux") {
        return { status: 0, stdout: Buffer.from("RGB,sixel\n"), stderr: Buffer.alloc(0) };
      }
      if (args[0] === "-list") {
        return {
          status: 0,
          stdout: Buffer.from("      SIXEL* SIXEL     rw-   DEC SIXEL Graphics Format\n"),
          stderr: Buffer.alloc(0),
        };
      }
      return { status: 0, stdout: Buffer.from("q\"1;1;1;1#0~~"), stderr: Buffer.alloc(0) };
    },
  });

  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].thumbnail, undefined);
  assert.equal(calls.some(({ args }) => args.at(-1) === "rgb:-"), false);
});

test("a failed thumbnail conversion leaves the Sixel confirmation preview intact", async () => {
  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { TMUX: "/tmp/tmux", WEZTERM_PANE: "1" },
    platform: "darwin",
    trueColor: true,
    sixelProcessRunner: async (command, args) => {
      if (command === "tmux") {
        return { status: 0, stdout: Buffer.from("RGB,sixel\n"), stderr: Buffer.alloc(0) };
      }
      if (args[0] === "-list") {
        return {
          status: 0,
          stdout: Buffer.from("      SIXEL* SIXEL     rw-   DEC SIXEL Graphics Format\n"),
          stderr: Buffer.alloc(0),
        };
      }
      if (args.at(-1) === "rgb:-") {
        return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("convert failed\n") };
      }
      return { status: 0, stdout: Buffer.from("q\"1;1;1;1#0~~"), stderr: Buffer.alloc(0) };
    },
  });

  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, "\x1bPq\"1;1;1;1#0~~\x1b\\");
  assert.equal(items[0].thumbnail, undefined);
});

test("macOS tmux fails closed when the client lacks Sixel support", async () => {
  const calls = [];
  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { TMUX: "/tmp/tmux", WEZTERM_PANE: "1" },
    platform: "darwin",
    sixelProcessRunner: async (command, args, options) => {
      calls.push({ command, args: [...args], options });
      return {
        status: 0,
        stdout: Buffer.from("RGB,hyperlinks\n"),
        stderr: Buffer.alloc(0),
      };
    },
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.match(items[0].warning, /does not advertise Sixel support/);
  assert.deepEqual(calls.map(({ command }) => command), ["tmux"]);
});

test("serialized preview messages cannot register a terminal-sequence renderer", () => {
  let rendererRegistered = false;
  registerImagePreviewDisplay({
    on() {},
    registerMessageRenderer() {
      rendererRegistered = true;
    },
  });

  assert.equal(rendererRegistered, false);
});

test("preview building rejects malformed or mismatched session image payloads", async () => {
  await assert.rejects(
    () => buildPreviewItems([{
      type: "image",
      data: " ".repeat(2_048),
      mimeType: "image/png",
    }], {
      environment: {
        [DISABLE_SIXEL_ENV]: "1",
        PI_IMAGE_TOOLS_MAX_IMAGE_BYTES: "4",
      },
    }),
    /encoded payload is too large/i,
  );

  await assert.rejects(
    () => withEnv(
      { [DISABLE_SIXEL_ENV]: "1" },
      () => buildPreviewItems([{
        type: "image",
        data: "%%%not-base64%%%",
        mimeType: "image/png",
      }]),
    ),
    /valid base64 data/i,
  );

  await assert.rejects(
    () => withEnv(
      { [DISABLE_SIXEL_ENV]: "1" },
      () => buildPreviewItems([{
        type: "image",
        data: Buffer.from("BM").toString("base64"),
        mimeType: "image/png",
      }]),
    ),
    /does not match declared MIME type image\/png/i,
  );
});

test("visual confirmation requires every preview item to render", () => {
  assert.equal(
    previewItemsCanRenderVisually([
      {
        protocol: "sixel",
        mimeType: SAMPLE_IMAGE.mimeType,
        rows: 1,
        maxWidthCells: 20,
        sixelSequence: "renderable",
      },
      {
        protocol: "native",
        mimeType: SAMPLE_IMAGE.mimeType,
        rows: 1,
        maxWidthCells: 20,
      },
    ]),
    false,
  );
});

test("draft confirmation rejects images that cannot all fit in the visual confirmation", async () => {
  const notifications = [];
  let customCalled = false;
  const confirmed = await confirmImagePayloadsBeforeSubmit(
    {
      cwd: process.cwd(),
      hasUI: true,
      mode: "tui",
      ui: {
        custom() {
          customCalled = true;
          return Promise.resolve(true);
        },
        notify(message, level) {
          notifications.push({ message, level });
        },
      },
    },
    [SAMPLE_IMAGE, SAMPLE_IMAGE, SAMPLE_IMAGE, SAMPLE_IMAGE],
  );

  assert.equal(confirmed, false);
  assert.equal(customCalled, false);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].message, /at most 3 images/);
  assert.equal(notifications[0].level, "warning");
});

test("draft confirmation is UI-only and accepts Enter or rejects Escape", async () => {
  const previewItems = [{
    protocol: "native",
    mimeType: SAMPLE_IMAGE.mimeType,
    rows: 1,
    maxWidthCells: 20,
    data: SAMPLE_IMAGE.data,
  }];
  const theme = {
    bold: (text) => text,
    fg: (_color, text) => text,
  };

  async function runWithKey(key) {
    let rendered = [];
    const ctx = {
      mode: "tui",
      ui: {
        custom(factory) {
          return new Promise((resolve) => {
            const component = factory({ requestRender() {} }, theme, {}, resolve);
            rendered = component.render(80);
            component.handleInput(key);
          });
        },
      },
    };

    const confirmed = await confirmPreviewItems(ctx, previewItems, { label: "Clipboard image" });
    return { confirmed, rendered };
  }

  const accepted = await runWithKey("\r");
  assert.equal(accepted.confirmed, true);
  assert.match(accepted.rendered.join("\n"), /NOT SENT/);
  assert.match(accepted.rendered.join("\n"), /Enter attach/);

  const rejected = await runWithKey("\x1b");
  assert.equal(rejected.confirmed, false);
});

test("unique attachment markers preserve image identity when another marker is deleted", () => {
  const first = {
    id: "111111111111",
    type: "image",
    data: "first-image",
    mimeType: "image/png",
    cacheForRecentPicker: false,
  };
  const second = {
    id: "222222222222",
    type: "image",
    data: "second-image",
    mimeType: "image/png",
    cacheForRecentPicker: true,
  };
  const firstMarker = attachmentMarker(first.id);
  const secondMarker = attachmentMarker(second.id);

  const submission = resolvePendingImageSubmission(
    `${secondMarker} describe this`,
    [first, second],
  );

  assert.equal(firstMarker === secondMarker, false);
  assert.equal(submission.images.length, 1);
  assert.equal(submission.images[0].id, second.id);
  assert.equal(submission.text, "describe this");
});

test("duplicate attachment markers cannot duplicate an image payload", () => {
  const pending = {
    id: "333333333333",
    type: "image",
    data: "one-image",
    mimeType: "image/png",
    cacheForRecentPicker: false,
  };
  const marker = attachmentMarker(pending.id);
  const submission = resolvePendingImageSubmission(`${marker} ${marker}`, [pending]);

  assert.equal(submission.images.length, 1);
  assert.equal(submission.text, "");
});

test("recent-image flow confirms visually without creating a pre-send session message", async () => {
  const fixture = createFixture();
  const imagePath = join(fixture.projectDir, "Screenshot verified.png");
  const previousRecentDirs = process.env.PI_IMAGE_TOOLS_RECENT_DIRS;
  const previousCapabilities = getCapabilities();
  const handlers = new Map();
  let command;
  let editorText = "";
  let sendMessageCalled = false;
  const theme = {
    bold: (text) => text,
    fg: (_color, text) => text,
  };

  try {
    writeFileSync(imagePath, Buffer.from(SAMPLE_IMAGE.data, "base64"));
    process.env.PI_IMAGE_TOOLS_RECENT_DIRS = fixture.projectDir;
    setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });

    const pi = {
      on(name, handler) {
        handlers.set(name, handler);
      },
      registerCommand(name, definition) {
        if (name === "paste-image") command = definition;
      },
      registerShortcut() {},
      registerMessageRenderer() {},
      sendMessage() {
        sendMessageCalled = true;
      },
    };
    imageToolsExtension(pi);

    const ctx = {
      cwd: fixture.projectDir,
      hasUI: true,
      mode: "tui",
      ui: {
        custom(factory) {
          return new Promise((resolve) => {
            const component = factory({ requestRender() {} }, theme, {}, resolve);
            assert.match(component.render(80).join("\n"), /NOT SENT/);
            component.handleInput("\r");
          });
        },
        notify() {},
        pasteToEditor(text) {
          editorText += text;
        },
        select(_title, options) {
          return Promise.resolve(options[0]);
        },
      },
    };

    await command.handler("recent", ctx);
    assert.match(editorText, /Image Attached/);
    assert.equal(sendMessageCalled, false);

    const transformed = await handlers.get("input")(
      { source: "interactive", text: `${editorText}describe this`, images: [] },
      ctx,
    );
    assert.equal(transformed.action, "transform");
    assert.equal(transformed.images.length, 1);
    assert.equal(transformed.images[0].mimeType, "image/png");
    assert.equal(sendMessageCalled, false);
  } finally {
    if (previousRecentDirs === undefined) delete process.env.PI_IMAGE_TOOLS_RECENT_DIRS;
    else process.env.PI_IMAGE_TOOLS_RECENT_DIRS = previousRecentDirs;
    setCapabilities(previousCapabilities);
    fixture.cleanup();
  }
});

test("interactive built-in image submissions require the same visual confirmation", async () => {
  const previousCapabilities = getCapabilities();
  setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
  const theme = {
    bold: (text) => text,
    fg: (_color, text) => text,
  };

  async function submitWithKey(key, image = SAMPLE_IMAGE) {
    const handlers = new Map();
    let restoredEditorText;
    const pi = {
      on(name, handler) {
        handlers.set(name, handler);
      },
      registerCommand() {},
      registerShortcut() {},
      registerMessageRenderer() {},
    };
    imageToolsExtension(pi);

    const ctx = {
      cwd: process.cwd(),
      hasUI: true,
      mode: "tui",
      ui: {
        custom(factory) {
          return new Promise((resolve) => {
            const component = factory({ requestRender() {} }, theme, {}, resolve);
            assert.match(component.render(80).join("\n"), /NOT SENT/);
            component.handleInput(key);
          });
        },
        notify() {},
        setEditorText(text) {
          restoredEditorText = text;
        },
      },
    };

    const result = await handlers.get("input")(
      { source: "interactive", text: "describe this", images: [image] },
      ctx,
    );
    return { result, restoredEditorText };
  }

  try {
    const accepted = await submitWithKey("\r");
    assert.equal(accepted.result.action, "continue");

    const rejected = await submitWithKey("\x1b");
    assert.equal(rejected.result.action, "handled");
    assert.equal(rejected.restoredEditorText, "describe this");

    const spoofed = await submitWithKey("\r", {
      type: "image",
      data: Buffer.from([0x42, 0x4d, 0x00, 0x00]).toString("base64"),
      mimeType: "image/png",
    });
    assert.equal(spoofed.result.action, "handled");
    assert.equal(spoofed.restoredEditorText, "describe this");
  } finally {
    setCapabilities(previousCapabilities);
  }
});

test("draft confirmation fails closed outside interactive TUI mode", async () => {
  let customCalled = false;
  const confirmed = await confirmPreviewItems(
    {
      mode: "rpc",
      ui: {
        custom() {
          customCalled = true;
        },
      },
    },
    [{
      protocol: "native",
      mimeType: SAMPLE_IMAGE.mimeType,
      rows: 1,
      maxWidthCells: 20,
      data: SAMPLE_IMAGE.data,
    }],
  );

  assert.equal(confirmed, false);
  assert.equal(customCalled, false);
});

test("buildPreviewItems injects the Windows PowerShell sixel runner without spawning PowerShell", async () => {
  const calls = [];
  const powerShellRunner = (script, options) => {
    calls.push({ script, options });
    if (script.includes("Get-Module -ListAvailable -Name Sixel")) {
      return Promise.resolve({
        ok: true,
        stdout: "Sixel/1.2.3\n",
        stderr: "",
        missingCommand: false,
      });
    }

    assert.match(script, /ConvertTo-Sixel/);
    return Promise.resolve({
      ok: true,
      stdout: "q\"1;1;1;1#0~~",
      stderr: "",
      missingCommand: false,
    });
  };

  const items = await buildPreviewItems([SAMPLE_IMAGE], {
    environment: { [FORCE_SIXEL_ENV]: "1" },
    platform: "win32",
    sixelPowerShellRunner: powerShellRunner,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.timeout, 120_000);
  assert.equal(calls[1].options.maxBuffer, 128 * 1024 * 1024);
  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "sixel");
  assert.equal(items[0].sixelSequence, "\x1bPq\"1;1;1;1#0~~\x1b\\");
});


test("buildPreviewItems waits asynchronously for sixel conversion timeout fallback", async () => {
  let finishConversion;
  let settled = false;
  const calls = [];
  const runner = (command, args, options) => {
    calls.push({ command, args: [...args], options });
    if (args[0] === "--version") {
      return Promise.resolve({
        status: 0,
        stdout: Buffer.from("img2sixel 1.10.3\n"),
        stderr: Buffer.alloc(0),
      });
    }

    return new Promise((resolve) => {
      finishConversion = () =>
        resolve({
          status: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          error: Object.assign(new Error("spawn img2sixel ETIMEDOUT"), { code: "ETIMEDOUT" }),
        });
    });
  };

  const previewPromise = buildPreviewItems([SAMPLE_IMAGE], {
    environment: { [FORCE_SIXEL_ENV]: "1" },
    platform: "linux",
    sixelProcessRunner: runner,
  });
  previewPromise.then(() => {
    settled = true;
  });

  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.length, 1);
  assert.equal(calls[1].options.timeout, 120_000);
  assert.equal(calls[1].options.maxBuffer, 128 * 1024 * 1024);

  finishConversion();
  const items = await previewPromise;
  assert.equal(items.length, 1);
  assert.equal(items[0].protocol, "native");
  assert.match(items[0].warning, /ETIMEDOUT/);
});


test("Sixel protocol normalization wraps bare converter output as complete DCS", () => {
  const normalized = ensureCompleteSixelSequence("q\"1;1;1;1#0~~\n");

  assert.equal(normalized.startsWith("\x1bPq"), true);
  assert.equal(normalized.endsWith("\x1b\\"), true);
  assert.equal(normalized.includes("\n"), false);
  assert.equal(ensureCompleteSixelSequence("abc"), "\x1bPqabc\x1b\\");
  assert.equal(ensureCompleteSixelSequence("\x1bP0;0;0qabc\x1b\\"), "\x1bP0;0;0qabc\x1b\\");
  assert.equal(ensureCompleteSixelSequence(""), "");
});

test("Sixel protocol normalization rejects embedded terminal control sequences", () => {
  assert.equal(
    ensureCompleteSixelSequence("\x1bPqabc\x1b\\\x1b]52;c;dGVzdA==\x07\x1b\\"),
    "",
  );
  assert.equal(ensureCompleteSixelSequence("qabc\x07"), "");
  assert.equal(ensureCompleteSixelSequence("\x1b]52;c;dGVzdA==\x07"), "");
});

test("terminal-facing text strips control characters", () => {
  assert.equal(sanitizeTerminalText("safe\nname\x1b]52;c;data\x07"), "safe name�]52;c;data�");
  assert.equal(getErrorMessage(new Error("bad\x1b]8;;https://example.invalid\x07")), "bad�]8;;https://example.invalid�");

  const label = formatRecentImageLabel({
    name: "screen\x1b]52;c;data\x07.png",
    path: "/tmp/screen\n.png",
    modifiedAtMs: 1_000,
    sizeBytes: 1_024,
  }, 61_000);
  assert.equal(/[\x00-\x1f\x7f-\x9f]/u.test(label), false);
  assert.match(label, /screen�\]52;c;data�\.png/);
});

test("shared image MIME utilities normalize parameters and preserve preferred mappings", () => {
  assert.equal(normalizeMimeType(" Image/PNG ; charset=binary "), "image/png");
  assert.equal(selectPreferredImageMimeType(["text/plain", "image/jpeg; quality=1"]), "image/jpeg; quality=1");
  assert.equal(extensionToMimeType(".jpeg"), "image/jpeg");
  assert.equal(mimeTypeToExtension("image/bmp; charset=binary"), "bmp");
});

test("Linux clipboard reader requires a graphical session before probing readers", async () => {
  assert.equal(hasGraphicalSession("linux", {}), false);
  assert.equal(hasGraphicalSession("linux", { DISPLAY: ":0" }), true);
  assert.equal(hasGraphicalSession("linux", { WAYLAND_DISPLAY: "wayland-0" }), true);
  assert.equal(hasGraphicalSession("win32", {}), true);

  await assert.rejects(
    () => readClipboardImage({ platform: "linux", environment: {} }),
    /requires a graphical desktop session/,
  );
});

test("Linux recent-image discovery includes cache and desktop screenshot defaults", () => {
  const fixture = createFixture();
  const cacheDirectory = join(fixture.projectDir, "cache");

  try {
    const discovery = discoverRecentImages({
      platform: "linux",
      homeDirectory: fixture.projectDir,
      environment: { PI_IMAGE_TOOLS_RECENT_CACHE_DIR: cacheDirectory },
    });

    assert.deepEqual(discovery.searchedDirectories, [
      cacheDirectory,
      join(fixture.projectDir, "Pictures", "Screenshots"),
      join(fixture.projectDir, "Pictures"),
      join(fixture.projectDir, "Downloads"),
      join(fixture.projectDir, "Desktop"),
    ]);
  } finally {
    fixture.cleanup();
  }
});

test("recent-cache pruning preserves non-extension-owned image files", () => {
  const fixture = createFixture();
  const cacheDirectory = join(fixture.projectDir, "cache");
  const oldOwnedFile = join(
    cacheDirectory,
    "pi-recent-1-00000000-0000-4000-8000-000000000000.png",
  );
  const userFile = join(cacheDirectory, "family.png");

  try {
    mkdirSync(cacheDirectory, { recursive: true });
    writeFileSync(oldOwnedFile, Buffer.from([1]));
    writeFileSync(userFile, Buffer.from([2]));
    const oldDate = new Date("2026-01-01T00:00:00Z");
    utimesSync(oldOwnedFile, oldDate, oldDate);
    utimesSync(userFile, oldDate, oldDate);

    const createdFile = persistImageToRecentCache(
      { bytes: new Uint8Array([3]), mimeType: "image/png" },
      {
        maxCacheFiles: 1,
        environment: { PI_IMAGE_TOOLS_RECENT_CACHE_DIR: cacheDirectory },
      },
    );

    assert.equal(existsSync(createdFile), true);
    assert.equal(existsSync(oldOwnedFile), false);
    assert.equal(existsSync(userFile), true);
  } finally {
    fixture.cleanup();
  }
});

test("recent-cache files and directories use private permissions", () => {
  const fixture = createFixture();
  const cacheDirectory = join(fixture.projectDir, "private-cache");

  try {
    const createdFile = persistImageToRecentCache(
      {
        bytes: new Uint8Array(Buffer.from(SAMPLE_IMAGE.data, "base64")),
        mimeType: "image/png",
      },
      { environment: { PI_IMAGE_TOOLS_RECENT_CACHE_DIR: cacheDirectory } },
    );

    assert.equal(typeof createdFile, "string");
    if (process.platform !== "win32") {
      assert.equal(statSync(cacheDirectory).mode & 0o777, 0o700);
      assert.equal(statSync(createdFile).mode & 0o777, 0o600);
    }
  } finally {
    fixture.cleanup();
  }
});

test("recent-cache pruning removes expired owned images but preserves user files", () => {
  const fixture = createFixture();
  const cacheDirectory = join(fixture.projectDir, "expiring-cache");
  const staleOwnedFile = join(
    cacheDirectory,
    "pi-recent-1-00000000-0000-4000-8000-000000000000.png",
  );
  const userFile = join(cacheDirectory, "keep-me.png");

  try {
    mkdirSync(cacheDirectory, { recursive: true });
    writeFileSync(staleOwnedFile, Buffer.from(SAMPLE_IMAGE.data, "base64"));
    writeFileSync(userFile, Buffer.from(SAMPLE_IMAGE.data, "base64"));
    const oldDate = new Date("2026-01-01T00:00:00Z");
    utimesSync(staleOwnedFile, oldDate, oldDate);
    utimesSync(userFile, oldDate, oldDate);

    persistImageToRecentCache(
      {
        bytes: new Uint8Array(Buffer.from(SAMPLE_IMAGE.data, "base64")),
        mimeType: "image/png",
      },
      {
        environment: { PI_IMAGE_TOOLS_RECENT_CACHE_DIR: cacheDirectory },
        maxCacheAgeMs: 24 * 60 * 60 * 1000,
        nowMs: new Date("2026-07-29T00:00:00Z").getTime(),
      },
    );

    assert.equal(existsSync(staleOwnedFile), false);
    assert.equal(existsSync(userFile), true);
  } finally {
    fixture.cleanup();
  }
});

test("recent-cache writes can be disabled", () => {
  const fixture = createFixture();
  const cacheDirectory = join(fixture.projectDir, "disabled-cache");

  try {
    const createdFile = persistImageToRecentCache(
      {
        bytes: new Uint8Array(Buffer.from(SAMPLE_IMAGE.data, "base64")),
        mimeType: "image/png",
      },
      {
        environment: {
          PI_IMAGE_TOOLS_RECENT_CACHE_DIR: cacheDirectory,
          PI_IMAGE_TOOLS_RECENT_CACHE_ENABLED: "0",
        },
      },
    );

    assert.equal(createdFile, null);
    assert.equal(existsSync(cacheDirectory), false);
  } finally {
    fixture.cleanup();
  }
});

test("recent image attachment loads enforce the configured max image byte limit", () => {
  const fixture = createFixture();
  const imagePath = join(fixture.projectDir, "oversized.png");

  try {
    writeFileSync(imagePath, Buffer.from([1, 2]));

    assert.throws(
      () =>
        loadRecentImage(
          {
            path: imagePath,
            name: "oversized.png",
            mimeType: "image/png",
            modifiedAtMs: Date.now(),
            sizeBytes: 2,
          },
          { PI_IMAGE_TOOLS_MAX_IMAGE_BYTES: "1" },
        ),
      /Recent image oversized\.png is too large/,
    );
  } finally {
    fixture.cleanup();
  }
});

test("recent image attachment loads re-check actual bytes when candidate metadata is stale", () => {
  const fixture = createFixture();
  const imagePath = join(fixture.projectDir, "stale-size.png");

  try {
    writeFileSync(imagePath, Buffer.from([1, 2]));

    assert.throws(
      () =>
        loadRecentImage(
          {
            path: imagePath,
            name: "stale-size.png",
            mimeType: "image/png",
            modifiedAtMs: Date.now(),
            sizeBytes: 1,
          },
          { PI_IMAGE_TOOLS_MAX_IMAGE_BYTES: "1" },
        ),
      /Recent image stale-size\.png is too large/,
    );
  } finally {
    fixture.cleanup();
  }
});

test("recent image attachment rejects extension and byte-signature mismatches", () => {
  const fixture = createFixture();
  const imagePath = join(fixture.projectDir, "spoofed.png");
  const bmpBytes = Buffer.from([0x42, 0x4d, 0x00, 0x00]);

  try {
    writeFileSync(imagePath, bmpBytes);
    assert.throws(
      () => loadRecentImage({
        path: imagePath,
        name: "spoofed.png",
        mimeType: "image/png",
        modifiedAtMs: Date.now(),
        sizeBytes: bmpBytes.length,
      }),
      /does not match declared MIME type image\/png/,
    );
  } finally {
    fixture.cleanup();
  }
});

test("base64 byte length validates payloads without decoding them", () => {
  assert.equal(getBase64DecodedByteLength("TQ=="), 1);
  assert.equal(getBase64DecodedByteLength("TWE="), 2);
  assert.equal(getBase64DecodedByteLength("TWFu"), 3);
  assert.equal(getBase64DecodedByteLength("TWE"), 2);
  assert.throws(() => getBase64DecodedByteLength("===="), /valid base64/);
  assert.throws(() => getBase64DecodedByteLength("abcde"), /valid base64/);
  assert.throws(() => getBase64DecodedByteLength("abcd$"), /valid base64/);
});

test("inline user preview schedules session patches and adds preview below latest user message", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const interactivePrototype = InteractiveMode.prototype;
  const userMessagePrototype = UserMessageComponent.prototype;
  const originalAddMessageToChat = interactivePrototype.addMessageToChat;
  const originalGetUserMessageText = interactivePrototype.getUserMessageText;
  const originalPreviewPatched = interactivePrototype.__piImageToolsPreviewPatched;
  const originalOriginalAdd = interactivePrototype.__piImageToolsOriginalAddMessageToChat;
  const originalOriginalGet = interactivePrototype.__piImageToolsOriginalGetUserMessageText;
  const originalRender = userMessagePrototype.render;
  const originalInlinePatched = userMessagePrototype.__piImageToolsInlinePatched;
  const originalInlineRender = userMessagePrototype.__piImageToolsInlineOriginalRender;
  const handlers = new Map();
  const scheduled = [];

  try {
    delete interactivePrototype.__piImageToolsPreviewPatched;
    delete interactivePrototype.__piImageToolsOriginalAddMessageToChat;
    delete interactivePrototype.__piImageToolsOriginalGetUserMessageText;
    delete userMessagePrototype.__piImageToolsInlinePatched;
    delete userMessagePrototype.__piImageToolsInlineOriginalRender;
    interactivePrototype.getUserMessageText = () => "";
    interactivePrototype.addMessageToChat = function addMessageFixture() {
      this.chatContainer.children.push(Object.create(userMessagePrototype));
    };
    userMessagePrototype.render = () => ["base message"];
    globalThis.setTimeout = (callback, delayMs) => {
      scheduled.push({ callback, delayMs });
      return { unref() {} };
    };

    registerInlineUserImagePreview({ on: (event, handler) => handlers.set(event, handler) });
    await handlers.get("session_start")?.({}, { cwd: originalCwd });
    assert.deepEqual(scheduled.map((entry) => entry.delayMs), [0, 25]);

    for (const entry of scheduled) {
      entry.callback();
    }

    const mode = Object.create(interactivePrototype);
    mode.chatContainer = { children: [] };
    const message = { role: "user", content: [SAMPLE_IMAGE] };
    assert.equal(mode.getUserMessageText(message), "[󰈟 1 image attached]");

    withEnv({ [DISABLE_SIXEL_ENV]: "1" }, () => {
      mode.addMessageToChat(message);
    });
    await Promise.resolve();
    const child = mode.chatContainer.children[0];
    const preview = mode.chatContainer.children[1];
    assert.equal(child instanceof UserMessageComponent, true);
    assert.equal(mode.chatContainer.children.length, 2);
    assert.ok(preview.render(40).includes("↳ pasted image preview"));
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    interactivePrototype.addMessageToChat = originalAddMessageToChat;
    interactivePrototype.getUserMessageText = originalGetUserMessageText;
    userMessagePrototype.render = originalRender;
    if (originalPreviewPatched === undefined) delete interactivePrototype.__piImageToolsPreviewPatched;
    else interactivePrototype.__piImageToolsPreviewPatched = originalPreviewPatched;
    if (originalOriginalAdd === undefined) delete interactivePrototype.__piImageToolsOriginalAddMessageToChat;
    else interactivePrototype.__piImageToolsOriginalAddMessageToChat = originalOriginalAdd;
    if (originalOriginalGet === undefined) delete interactivePrototype.__piImageToolsOriginalGetUserMessageText;
    else interactivePrototype.__piImageToolsOriginalGetUserMessageText = originalOriginalGet;
    if (originalInlinePatched === undefined) delete userMessagePrototype.__piImageToolsInlinePatched;
    else userMessagePrototype.__piImageToolsInlinePatched = originalInlinePatched;
    if (originalInlineRender === undefined) delete userMessagePrototype.__piImageToolsInlineOriginalRender;
    else userMessagePrototype.__piImageToolsInlineOriginalRender = originalInlineRender;
  }
});

test("recent-cache writes enforce the configured max image byte limit", () => {
  const fixture = createFixture();

  try {
    assert.throws(
      () =>
        persistImageToRecentCache(
          { bytes: new Uint8Array([1, 2]), mimeType: "image/png" },
          {
            environment: {
              PI_IMAGE_TOOLS_RECENT_CACHE_DIR: join(fixture.projectDir, "cache"),
              PI_IMAGE_TOOLS_MAX_IMAGE_BYTES: "1",
            },
          },
        ),
      /Cached image is too large/,
    );
  } finally {
    fixture.cleanup();
  }
});
