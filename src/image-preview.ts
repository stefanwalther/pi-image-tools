import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  calculateImageRows,
  Container,
  getCapabilities,
  getCellDimensions,
  getImageDimensions,
  Image,
  Spacer,
  Text,
  type Component,
} from "@earendil-works/pi-tui";

import type { DebugLogger } from "./debug-logger.js";
import { getErrorMessage, sanitizeTerminalText } from "./errors.js";
import { IMAGEMAGICK_RESOURCE_LIMIT_ARGS } from "./imagemagick-limits.js";
import {
  assertBase64InputWithinByteLimit,
  assertImageWithinByteLimit,
  getBase64DecodedByteLength,
  normalizeBase64Data,
} from "./image-size.js";
import { assertImageBytesMatchMimeType, mimeTypeToExtension } from "./image-mime.js";
import {
  calculateThumbnailPixelSize,
  renderHalfBlockThumbnail,
  type HalfBlockThumbnail,
} from "./half-block-thumbnail.js";
import { logPreviewEvent, logPreviewHandlerError } from "./preview-logging.js";
import { runBufferedCommand, runPowerShellCommandAsync, type BufferedCommandResult, type PowerShellCommandResult, type RunPowerShellCommandOptions } from "./powershell.js";
import { buildSixelRenderLines, ensureCompleteSixelSequence } from "./sixel-protocol.js";
import {
  type TerminalImageWidthOptions,
  resolveTerminalImageWidthCells,
} from "./terminal-image-width.js";

export const MAX_IMAGES_PER_PREVIEW = 3;
const POWER_SHELL_TIMEOUT_MS = 120_000;
const POWER_SHELL_MAX_BUFFER_BYTES = 128 * 1024 * 1024;
const SIXEL_PROCESS_TIMEOUT_MS = 120_000;
const SIXEL_PROCESS_MAX_BUFFER_BYTES = 128 * 1024 * 1024;
const SIXEL_DETECTION_TIMEOUT_MS = 15_000;
const SIXEL_DETECTION_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const FORCE_SIXEL_ENV_VAR = "PI_IMAGE_TOOLS_FORCE_SIXEL";
const DISABLE_SIXEL_ENV_VAR = "PI_IMAGE_TOOLS_DISABLE_SIXEL";
const DISABLE_THUMBNAIL_ENV_VAR = "PI_IMAGE_TOOLS_DISABLE_THUMBNAIL";
const THUMBNAIL_PROCESS_TIMEOUT_MS = 30_000;
const THUMBNAIL_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const THUMBNAIL_COMMAND_CANDIDATES = ["magick", "convert"] as const;

export type ImagePayload = {
  type: "image";
  data: string;
  mimeType: string;
};

type SixelConverter =
  | "powershell-sixel"
  | "img2sixel"
  | "imagemagick-magick"
  | "imagemagick-convert";
type SixelProcessRunner = (
  command: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide?: boolean },
) => Promise<BufferedCommandResult>;

type SixelPowerShellRunner = (
  script: string,
  options: RunPowerShellCommandOptions,
) => Promise<PowerShellCommandResult>;

type SixelAvailability = {
  checked: boolean;
  available: boolean;
  converter?: SixelConverter;
  version?: string;
  reason?: string;
};

export type ImagePreviewItem = {
  protocol: "sixel" | "native";
  mimeType: string;
  rows: number;
  maxWidthCells: number;
  sixelSequence?: string;
  data?: string;
  warning?: string;
  /**
   * Text-cell rendering of the image, used by the persistent transcript
   * preview. Sixel and Kitty payloads are resident terminal image objects; a
   * multiplexer re-transmits them on every pane repaint, which makes them a
   * poor fit for a region the TUI repaints continuously.
   */
  thumbnail?: HalfBlockThumbnail;
};

export interface ImagePreviewTheme {
  fg(color: string, text: string): string;
}

class TerminalSequenceImageComponent implements Component {
  constructor(
    private readonly sequence: string,
    private readonly rows: number,
  ) {}

  invalidate(): void {}

  render(_width: number): string[] {
    return buildSixelRenderLines(this.sequence, this.rows);
  }
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? sanitizeTerminalText(value).trim() : "";
}

function normalizeEnvValue(value: string | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  const normalized = normalizeEnvValue(value);
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function shouldAttemptSixelRendering(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (isTruthyEnvFlag(environment[DISABLE_SIXEL_ENV_VAR])) {
    return false;
  }

  if (platform !== "win32" && platform !== "linux" && platform !== "darwin") {
    return false;
  }

  if (isTruthyEnvFlag(environment[FORCE_SIXEL_ENV_VAR])) {
    return true;
  }

  if (platform === "darwin" && !environment.TMUX) {
    return false;
  }

  return !getCapabilities().images;
}

const sixelAvailabilityState: SixelAvailability = {
  checked: false,
  available: false,
};

function resolveSixelAvailabilityState(
  forceRefresh: boolean,
  useCache: boolean,
): SixelAvailability {
  return useCache ? sixelAvailabilityState : { checked: false, available: false };
}

function shouldShortCircuitSixelCheck(
  state: SixelAvailability,
  forceRefresh: boolean,
): boolean {
  return state.checked && !forceRefresh;
}

async function ensureSixelModuleAvailable(
  forceRefresh = false,
  powerShellRunner: SixelPowerShellRunner = runPowerShellCommandAsync,
): Promise<SixelAvailability> {
  const useCache = powerShellRunner === runPowerShellCommandAsync;
  const state = resolveSixelAvailabilityState(forceRefresh, useCache);

  if (shouldShortCircuitSixelCheck(state, forceRefresh)) {
    return state;
  }

  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$module = Get-Module -ListAvailable -Name Sixel | Sort-Object Version -Descending | Select-Object -First 1
if ($null -eq $module) {
  Write-Error 'Sixel PowerShell module is unavailable. Install the Sixel module manually to enable Sixel previews.'
}

Write-Output ('Sixel/' + $module.Version.ToString())
`;

  const result = await powerShellRunner(script, {
    timeout: POWER_SHELL_TIMEOUT_MS,
    maxBuffer: POWER_SHELL_MAX_BUFFER_BYTES,
  });
  state.checked = true;

  if (!result.ok) {
    const stderr = normalizeText(result.stderr);
    const stdout = normalizeText(result.stdout);
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason =
      stderr || stdout || result.reason || "Failed to detect the Sixel PowerShell module.";
    return state;
  }

  const marker = normalizeText(result.stdout)
    .split(/\r?\n/)
    .find((line) => line.startsWith("Sixel/"));
  state.available = true;
  state.converter = "powershell-sixel";
  state.version = marker ? marker.slice("Sixel/".length) : undefined;
  state.reason = undefined;
  return state;
}

async function ensureLinuxSixelConverterAvailable(
  forceRefresh = false,
  processRunner: SixelProcessRunner = runBufferedCommand,
): Promise<SixelAvailability> {
  const useCache = processRunner === runBufferedCommand;
  const state = resolveSixelAvailabilityState(forceRefresh, useCache);

  if (shouldShortCircuitSixelCheck(state, forceRefresh)) {
    return state;
  }

  state.checked = true;

  const result = await processRunner("img2sixel", ["--version"], {
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
  });

  if (result.error) {
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason = isErrnoLike(result.error, "ENOENT")
      ? "img2sixel is not installed. Install libsixel-bin or an equivalent package to enable Linux Sixel previews."
      : getErrorMessage(result.error);
    return state;
  }

  if (result.status !== 0) {
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason = normalizeText(result.stderr.toString("utf8")) || normalizeText(result.stdout.toString("utf8")) || "img2sixel detection failed.";
    return state;
  }

  state.available = true;
  state.converter = "img2sixel";
  state.version = normalizeText(result.stdout.toString("utf8")).split(/\r?\n/)[0] || undefined;
  state.reason = undefined;
  return state;
}

async function ensureDarwinSixelConverterAvailable(
  environment: NodeJS.ProcessEnv,
  forceRefresh = false,
  processRunner: SixelProcessRunner = runBufferedCommand,
): Promise<SixelAvailability> {
  const useCache = processRunner === runBufferedCommand;
  const state = resolveSixelAvailabilityState(forceRefresh, useCache);

  if (shouldShortCircuitSixelCheck(state, forceRefresh)) {
    return state;
  }

  state.checked = true;
  if (!environment.TMUX) {
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason = "The macOS Sixel fallback is enabled only when Pi runs inside tmux.";
    return state;
  }

  const tmuxResult = await processRunner(
    "tmux",
    ["display-message", "-p", "#{client_termfeatures}"],
    {
      timeout: SIXEL_DETECTION_TIMEOUT_MS,
      maxBuffer: SIXEL_DETECTION_MAX_BUFFER_BYTES,
    },
  );
  if (tmuxResult.error || tmuxResult.status !== 0) {
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason = tmuxResult.error
      ? `Could not verify tmux Sixel support: ${getErrorMessage(tmuxResult.error)}`
      : normalizeText(tmuxResult.stderr.toString("utf8")) ||
        "Could not verify tmux Sixel support.";
    return state;
  }

  const tmuxFeatures = normalizeText(tmuxResult.stdout.toString("utf8"))
    .split(",")
    .map((feature) => feature.trim().toLowerCase());
  if (!tmuxFeatures.includes("sixel")) {
    state.available = false;
    state.converter = undefined;
    state.version = undefined;
    state.reason = "The attached tmux client does not advertise Sixel support.";
    return state;
  }

  const failures: string[] = [];
  const candidates = [
    ["magick", "imagemagick-magick"],
    ["convert", "imagemagick-convert"],
  ] as const;
  for (const [command, converter] of candidates) {
    const result = await processRunner(command, ["-list", "format"], {
      timeout: SIXEL_DETECTION_TIMEOUT_MS,
      maxBuffer: SIXEL_DETECTION_MAX_BUFFER_BYTES,
    });
    if (result.error) {
      if (!isErrnoLike(result.error, "ENOENT")) {
        failures.push(`${command}: ${getErrorMessage(result.error)}`);
      }
      continue;
    }
    if (result.status !== 0) {
      const detail =
        normalizeText(result.stderr.toString("utf8")) ||
        normalizeText(result.stdout.toString("utf8"));
      failures.push(`${command}: ${detail || `exited with status ${result.status}`}`);
      continue;
    }

    const hasSixelWriter = result.stdout
      .toString("utf8")
      .split(/\r?\n/)
      .some((line) => /\bSIXEL\b/i.test(line) && /\brw[-+]?(?:\s|$)/i.test(line));
    if (!hasSixelWriter) {
      failures.push(`${command}: this ImageMagick build has no Sixel writer`);
      continue;
    }

    state.available = true;
    state.converter = converter;
    state.version = command;
    state.reason = undefined;
    return state;
  }

  state.available = false;
  state.converter = undefined;
  state.version = undefined;
  state.reason =
    "ImageMagick with Sixel write support is unavailable." +
    (failures.length > 0 ? ` ${failures.join("; ")}` : "");
  return state;
}

function ensureSixelConverterAvailable(
  forceRefresh = false,
  platform: NodeJS.Platform = process.platform,
  processRunner: SixelProcessRunner = runBufferedCommand,
  powerShellRunner: SixelPowerShellRunner = runPowerShellCommandAsync,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SixelAvailability> {
  if (platform === "linux") {
    return ensureLinuxSixelConverterAvailable(forceRefresh, processRunner);
  }
  if (platform === "darwin") {
    return ensureDarwinSixelConverterAvailable(environment, forceRefresh, processRunner);
  }

  return ensureSixelModuleAvailable(forceRefresh, powerShellRunner);
}

function isErrnoLike(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === code;
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function normalizeSixelProcessResult(
  result: BufferedCommandResult,
): { sequence?: string; error?: string } {
  if (result.error) {
    return { error: `Sixel conversion failed: ${getErrorMessage(result.error)}` };
  }

  if (result.status !== 0) {
    const detail =
      normalizeText(result.stderr.toString("utf8")) ||
      normalizeText(result.stdout.toString("utf8"));
    return {
      error: detail
        ? `Sixel conversion failed: ${detail}`
        : "Sixel conversion failed for an unknown reason.",
    };
  }

  const normalized = ensureCompleteSixelSequence(result.stdout.toString("utf8"));
  return normalized
    ? { sequence: normalized }
    : { error: "Sixel conversion produced empty output." };
}

async function convertImageToSixelSequence(
  image: ImagePayload,
  converter: SixelConverter,
  maxWidthCells: number,
  processRunner: SixelProcessRunner = runBufferedCommand,
  powerShellRunner: SixelPowerShellRunner = runPowerShellCommandAsync,
): Promise<{ sequence?: string; error?: string }> {
  const tempBaseDir = mkdtempSync(join(tmpdir(), "pi-image-tools-image-"));

  try {
    const normalizedData = normalizeBase64Data(image.data);
    assertImageWithinByteLimit(getBase64DecodedByteLength(normalizedData), "Preview image");
    const bytes = Buffer.from(normalizedData, "base64");
    if (bytes.length === 0) {
      return { error: "Image conversion failed: clipboard payload was empty." };
    }

    const canonicalMimeType = assertImageBytesMatchMimeType(
      bytes,
      image.mimeType,
      "Preview image",
    );
    const imagePath = join(
      tempBaseDir,
      `preview.${mimeTypeToExtension(canonicalMimeType)}`,
    );
    writeFileSync(imagePath, bytes, { flag: "wx", mode: 0o600 });

    if (converter === "img2sixel") {
      const result = await processRunner("img2sixel", [imagePath], {
        timeout: SIXEL_PROCESS_TIMEOUT_MS,
        maxBuffer: SIXEL_PROCESS_MAX_BUFFER_BYTES,
      });
      return normalizeSixelProcessResult(result);
    }

    if (
      converter === "imagemagick-magick" ||
      converter === "imagemagick-convert"
    ) {
      const command = converter === "imagemagick-magick" ? "magick" : "convert";
      const cellDimensions = getCellDimensions();
      const targetWidthPixels = Math.max(
        1,
        Math.min(4096, Math.round(maxWidthCells * Math.max(1, cellDimensions.widthPx))),
      );
      const targetHeightPixels = Math.max(
        1,
        Math.min(4096, Math.round(80 * Math.max(1, cellDimensions.heightPx))),
      );
      const result = await processRunner(
        command,
        [
          ...IMAGEMAGICK_RESOURCE_LIMIT_ARGS,
          imagePath,
          "-resize", `${targetWidthPixels}x${targetHeightPixels}>`,
          "sixel:-",
        ],
        {
          timeout: SIXEL_PROCESS_TIMEOUT_MS,
          maxBuffer: SIXEL_PROCESS_MAX_BUFFER_BYTES,
        },
      );
      return normalizeSixelProcessResult(result);
    }

    const escapedPath = escapePowerShellSingleQuoted(imagePath);

    const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$path = '${escapedPath}'

Import-Module Sixel -ErrorAction Stop
if (-not (Test-Path -LiteralPath $path)) {
  throw "Image path does not exist: $path"
}

$rendered = ConvertTo-Sixel -Path $path -Protocol Sixel -Force
if ([string]::IsNullOrWhiteSpace($rendered)) {
  throw 'ConvertTo-Sixel returned empty output.'
}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Write-Output $rendered
`;

    const result = await powerShellRunner(script, {
      timeout: POWER_SHELL_TIMEOUT_MS,
      maxBuffer: POWER_SHELL_MAX_BUFFER_BYTES,
    });
    if (!result.ok) {
      const detail = normalizeText(result.stderr) || normalizeText(result.stdout) || result.reason;
      return {
        error: detail
          ? `Sixel conversion failed: ${detail}`
          : "Sixel conversion failed for an unknown reason.",
      };
    }

    const normalized = ensureCompleteSixelSequence(result.stdout);
    if (!normalized) {
      return { error: "Sixel conversion produced empty output." };
    }

    return { sequence: normalized };
  } catch (error) {
    return { error: `Sixel conversion failed: ${getErrorMessage(error)}` };
  } finally {
    try {
      rmSync(tempBaseDir, { recursive: true, force: true });
    } catch (error) {
      // Temp-directory cleanup is best-effort; the OS reclaims leftover dirs.
      void error;
    }
  }
}

let cachedThumbnailCommand: string | undefined;

function shouldBuildThumbnail(environment: NodeJS.ProcessEnv, trueColor: boolean): boolean {
  if (isTruthyEnvFlag(environment[DISABLE_THUMBNAIL_ENV_VAR])) {
    return false;
  }

  return trueColor;
}

/**
 * Render the image into half-block text cells via ImageMagick's raw RGB writer.
 *
 * The converter only ever hands back binary pixel data; every escape sequence
 * in the result is generated locally from clamped channel values.
 */
async function convertImageToThumbnail(
  image: ImagePayload,
  maxWidthCells: number,
  processRunner: SixelProcessRunner = runBufferedCommand,
): Promise<{ thumbnail?: HalfBlockThumbnail; error?: string }> {
  const dimensions = getImageDimensions(image.data, image.mimeType);
  if (!dimensions) {
    return { error: "Thumbnail rendering failed: unsupported image dimensions." };
  }

  const { widthPx, heightPx } = calculateThumbnailPixelSize(
    dimensions.widthPx,
    dimensions.heightPx,
    maxWidthCells,
  );

  const tempBaseDir = mkdtempSync(join(tmpdir(), "pi-image-tools-thumb-"));
  try {
    const normalizedData = normalizeBase64Data(image.data);
    assertImageWithinByteLimit(getBase64DecodedByteLength(normalizedData), "Preview image");
    const bytes = Buffer.from(normalizedData, "base64");
    if (bytes.length === 0) {
      return { error: "Thumbnail rendering failed: clipboard payload was empty." };
    }

    const canonicalMimeType = assertImageBytesMatchMimeType(bytes, image.mimeType, "Preview image");
    const imagePath = join(tempBaseDir, `preview.${mimeTypeToExtension(canonicalMimeType)}`);
    writeFileSync(imagePath, bytes, { flag: "wx", mode: 0o600 });

    // Only a working converter is remembered. A failure is never cached, so a
    // transient ImageMagick problem cannot disable thumbnails for the session.
    const useCache = processRunner === runBufferedCommand;
    const candidates =
      useCache && cachedThumbnailCommand ? [cachedThumbnailCommand] : THUMBNAIL_COMMAND_CANDIDATES;

    let lastError = "ImageMagick is unavailable for thumbnail rendering.";
    for (const command of candidates) {
      const result = await processRunner(
        command,
        [
          ...IMAGEMAGICK_RESOURCE_LIMIT_ARGS,
          imagePath,
          "-alpha", "remove",
          "-alpha", "off",
          "-resize", `${widthPx}x${heightPx}!`,
          "-depth", "8",
          "rgb:-",
        ],
        {
          timeout: THUMBNAIL_PROCESS_TIMEOUT_MS,
          maxBuffer: THUMBNAIL_MAX_BUFFER_BYTES,
        },
      );

      if (result.error) {
        if (isErrnoLike(result.error, "ENOENT")) {
          continue;
        }
        lastError = `Thumbnail rendering failed: ${getErrorMessage(result.error)}`;
        continue;
      }

      if (result.status !== 0) {
        lastError =
          normalizeText(result.stderr.toString("utf8")) ||
          `Thumbnail rendering failed with status ${result.status}.`;
        continue;
      }

      const thumbnail = renderHalfBlockThumbnail(result.stdout, widthPx, heightPx);
      if (thumbnail.lines.length === 0) {
        lastError = "Thumbnail rendering produced empty output.";
        continue;
      }

      if (useCache) {
        cachedThumbnailCommand = command;
      }
      return { thumbnail };
    }

    return { error: lastError };
  } catch (error) {
    return { error: `Thumbnail rendering failed: ${getErrorMessage(error)}` };
  } finally {
    try {
      rmSync(tempBaseDir, { recursive: true, force: true });
    } catch (error) {
      // Temp-directory cleanup is best-effort; the OS reclaims leftover dirs.
      void error;
    }
  }
}

function validateImagePayload(
  image: ImagePayload,
  environment: NodeJS.ProcessEnv,
): ImagePayload {
  assertBase64InputWithinByteLimit(image.data, "Preview image", environment);
  const normalizedData = normalizeBase64Data(image.data);
  const decodedByteLength = getBase64DecodedByteLength(normalizedData);
  assertImageWithinByteLimit(decodedByteLength, "Preview image", environment);
  const bytes = Buffer.from(normalizedData, "base64");
  const mimeType = assertImageBytesMatchMimeType(bytes, image.mimeType, "Preview image");
  return { type: "image", data: normalizedData, mimeType };
}

function estimateImageRows(image: ImagePayload, maxWidthCells: number): number {
  const dimensions = getImageDimensions(image.data, image.mimeType);
  if (!dimensions) {
    return 12;
  }

  return Math.max(1, Math.min(calculateImageRows(dimensions, maxWidthCells), 80));
}

export type BuildPreviewItemsOptions = TerminalImageWidthOptions & {
  environment?: NodeJS.ProcessEnv;
  logger?: DebugLogger;
  platform?: NodeJS.Platform;
  sixelProcessRunner?: SixelProcessRunner;
  sixelPowerShellRunner?: SixelPowerShellRunner;
  /** Overrides the detected truecolor capability. Tests inject this. */
  trueColor?: boolean;
};

export async function buildPreviewItems(
  images: readonly ImagePayload[],
  options: BuildPreviewItemsOptions = {},
): Promise<ImagePreviewItem[]> {
  const environment = options.environment ?? process.env;
  const selectedImages = images
    .slice(0, MAX_IMAGES_PER_PREVIEW)
    .map((image) => validateImagePayload(image, environment));
  if (selectedImages.length === 0) {
    return [];
  }

  const maxWidthCells = resolveTerminalImageWidthCells(options);
  const platform = options.platform ?? process.platform;
  const processRunner = options.sixelProcessRunner ?? runBufferedCommand;
  const powerShellRunner = options.sixelPowerShellRunner ?? runPowerShellCommandAsync;
  const attemptSixel = shouldAttemptSixelRendering(environment, platform);
  const sixelState = attemptSixel
    ? await ensureSixelConverterAvailable(
        false,
        platform,
        processRunner,
        powerShellRunner,
        environment,
      )
    : undefined;

  logPreviewEvent(options.logger, "image-preview.sixel.detected", {
    attemptSixel,
    available: sixelState?.available ?? false,
    converter: sixelState?.converter ?? null,
    reason: sixelState?.reason ?? null,
    platform,
  });

  const items: ImagePreviewItem[] = [];
  for (const image of selectedImages) {
    const rows = estimateImageRows(image, maxWidthCells);

    if (attemptSixel && sixelState?.available && sixelState.converter) {
      const conversion = await convertImageToSixelSequence(
        image,
        sixelState.converter,
        maxWidthCells,
        processRunner,
        powerShellRunner,
      );
      if (conversion.sequence) {
        logPreviewEvent(options.logger, "image-preview.sixel.converted", {
          converter: sixelState.converter,
          mimeType: image.mimeType,
          rows,
          maxWidthCells,
        });

        // The transcript preview must not hold a resident image object, so
        // build a text-cell thumbnail alongside the Sixel confirmation preview.
        let thumbnail: HalfBlockThumbnail | undefined;
        if (shouldBuildThumbnail(environment, options.trueColor ?? getCapabilities().trueColor)) {
          const thumbnailResult = await convertImageToThumbnail(image, maxWidthCells, processRunner);
          thumbnail = thumbnailResult.thumbnail;
          logPreviewEvent(options.logger, "image-preview.thumbnail.rendered", {
            mimeType: image.mimeType,
            columns: thumbnail?.columns ?? 0,
            rows: thumbnail?.rows ?? 0,
            error: thumbnailResult.error ?? null,
          });
        }

        items.push({
          protocol: "sixel",
          mimeType: image.mimeType,
          rows,
          maxWidthCells,
          sixelSequence: conversion.sequence,
          thumbnail,
        });
        continue;
      }

      logPreviewEvent(options.logger, "image-preview.sixel.conversion_failed", {
        converter: sixelState.converter,
        mimeType: image.mimeType,
        error: conversion.error ?? "unknown",
      });

      items.push({
        protocol: "native",
        mimeType: image.mimeType,
        rows,
        maxWidthCells,
        data: image.data,
        warning: conversion.error,
      });
      continue;
    }

    items.push({
      protocol: "native",
      mimeType: image.mimeType,
      rows,
      maxWidthCells,
      data: image.data,
      warning:
        attemptSixel && sixelState && !sixelState.available
          ? `Sixel preview unavailable: ${sixelState.reason || "missing Sixel converter."}`
          : undefined,
    });
  }

  return items;
}

export function previewItemsCanRenderVisually(items: readonly ImagePreviewItem[]): boolean {
  if (items.length === 0) {
    return false;
  }

  const nativeImagesAvailable = Boolean(getCapabilities().images);
  return items.every((item) =>
    (item.protocol === "sixel" && Boolean(item.sixelSequence)) ||
    (item.protocol === "native" && nativeImagesAvailable && Boolean(item.data))
  );
}

export function createImagePreviewComponent(
  items: readonly ImagePreviewItem[],
  theme: ImagePreviewTheme,
  label = "pasted image preview",
): Component {
  const container = new Container();
  const imageCount = items.length;
  const imageLabel = imageCount === 1 ? "image" : "images";

  container.addChild(new Spacer(1));
  container.addChild(new Text(theme.fg("muted", `↳ ${label} · ${imageCount} ${imageLabel}`), 0, 0));

  for (const item of items) {
    container.addChild(new Spacer(1));

    if (item.protocol === "sixel" && item.sixelSequence) {
      container.addChild(new TerminalSequenceImageComponent(item.sixelSequence, item.rows));
    } else if (item.data) {
      container.addChild(
        new Image(
          item.data,
          item.mimeType,
          {
            fallbackColor: (text: string) => theme.fg("toolOutput", text),
          },
          {
            maxWidthCells: item.maxWidthCells,
          },
        ),
      );
    }

    if (item.warning) {
      container.addChild(new Text(theme.fg("warning", item.warning), 0, 0));
    }
  }

  return container;
}

export interface RegisterImagePreviewDisplayOptions {
  logger?: DebugLogger;
}

export function registerImagePreviewDisplay(
  pi: ExtensionAPI,
  options: RegisterImagePreviewDisplayOptions = {},
): void {
  let warnedSixelSetup = false;

  pi.on("session_start", async (_event, ctx) => {
    try {
      if (!shouldAttemptSixelRendering()) {
        return;
      }

      const availability = await ensureSixelConverterAvailable();
      if (!availability.available && !warnedSixelSetup && ctx.hasUI) {
        warnedSixelSetup = true;
        ctx.ui.notify(
          `Image preview fallback active: ${availability.reason || "Sixel module unavailable."}`,
          "warning",
        );
      }
    } catch (error) {
      logPreviewHandlerError(options.logger, "image-preview.session_start_failed", error);
    }
  });
}
