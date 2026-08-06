import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerPasteImageCommand } from "./commands.js";
import { loadImageToolsConfig } from "./config.js";
import { DebugLogger } from "./debug-logger.js";
import { getErrorMessage, sanitizeTerminalText } from "./errors.js";
import { assertImageWithinByteLimit } from "./image-size.js";
import { registerImagePasteKeybindings } from "./keybindings.js";
import {
  attachmentMarker,
  createPendingImage,
  resolvePendingImageSubmission,
  type ImagePayload,
  type PendingImage,
} from "./pending-images.js";
import type { ClipboardImage, PasteContext } from "./types.js";

const RECENT_IMAGE_ENV_VAR = "PI_IMAGE_TOOLS_RECENT_DIRS";
const RECENT_IMAGE_CACHE_DIR_ENV_VAR = "PI_IMAGE_TOOLS_RECENT_CACHE_DIR";
const RECENT_IMAGE_CACHE_ENABLED_ENV_VAR = "PI_IMAGE_TOOLS_RECENT_CACHE_ENABLED";

type ClipboardModule = typeof import("./clipboard.js");
type DraftImageConfirmationModule = typeof import("./draft-image-confirmation.js");
type ImagePreviewModule = typeof import("./image-preview.js");
type InlineUserPreviewModule = typeof import("./inline-user-preview.js");
type RecentImagesModule = typeof import("./recent-images.js");

const lazyModules = new Map<string, Promise<unknown>>();
const imagePreviewDisplayRegistrations = new WeakSet<ExtensionAPI>();
const inlineUserPreviewRegistrations = new WeakSet<ExtensionAPI>();
const previewRegistrationPromises = new WeakMap<ExtensionAPI, Promise<void>>();

/**
 * Lazily import and cache a module by key. The factory uses a literal
 * `import("./path.js")` so TypeScript keeps full module-type inference; the
 * key retains a single in-flight promise per module across calls.
 */
function loadModule<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const cached = lazyModules.get(key);
  if (cached !== undefined) {
    return cached as Promise<T>;
  }

  const promise = factory();
  lazyModules.set(key, promise);
  return promise;
}

async function ensureImagePreviewDisplayRegistered(
  pi: ExtensionAPI,
  logger: DebugLogger,
): Promise<ImagePreviewModule> {
  const module = await loadModule<ImagePreviewModule>("image-preview", () => import("./image-preview.js"));
  if (!imagePreviewDisplayRegistrations.has(pi)) {
    imagePreviewDisplayRegistrations.add(pi);
    module.registerImagePreviewDisplay(pi, { logger });
  }
  return module;
}

async function ensurePreviewRegistrations(pi: ExtensionAPI, logger: DebugLogger): Promise<void> {
  let registrationPromise = previewRegistrationPromises.get(pi);
  if (registrationPromise === undefined) {
    registrationPromise = (async () => {
      await ensureImagePreviewDisplayRegistered(pi, logger);

      if (!inlineUserPreviewRegistrations.has(pi)) {
        const module = await loadModule<InlineUserPreviewModule>("inline-user-preview", () => import("./inline-user-preview.js"));
        inlineUserPreviewRegistrations.add(pi);
        module.registerInlineUserImagePreview(pi, { logger });
      }
    })();
    previewRegistrationPromises.set(pi, registrationPromise);
  }

  await registrationPromise;
}

function imageToBase64(image: ClipboardImage): string {
  assertImageWithinByteLimit(image.bytes.length, "Image attachment");
  return Buffer.from(image.bytes).toString("base64");
}

function extractImagePayloads(value: unknown): ImagePayload[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const images: ImagePayload[] = [];
  for (const item of value) {
    if (
      typeof item !== "object" ||
      item === null ||
      (item as { type?: unknown }).type !== "image" ||
      typeof (item as { data?: unknown }).data !== "string" ||
      typeof (item as { mimeType?: unknown }).mimeType !== "string"
    ) {
      continue;
    }

    images.push({
      type: "image",
      data: (item as { data: string }).data,
      mimeType: (item as { mimeType: string }).mimeType,
    });
  }
  return images;
}

async function cacheImageForRecentPicker(ctx: PasteContext, image: ClipboardImage): Promise<void> {
  try {
    const { persistImageToRecentCache } = await loadModule<RecentImagesModule>("recent-images", () => import("./recent-images.js"));
    persistImageToRecentCache(image);
  } catch (error) {
    if (ctx.hasUI) {
      ctx.ui.notify(
        `Image attached, but failed to cache for /paste-image recent: ${getErrorMessage(error)}`,
        "warning",
      );
    }
  }
}

function queueImageAttachment(
  ctx: PasteContext,
  pendingImages: PendingImage[],
  image: ClipboardImage,
  successMessage: string,
  options: { cacheForRecentPicker?: boolean } = {},
): void {
  const pendingImage = createPendingImage(
    {
      type: "image",
      data: imageToBase64(image),
      mimeType: image.mimeType,
    },
    options.cacheForRecentPicker === true,
    pendingImages,
  );
  pendingImages.push(pendingImage);

  if (!ctx.hasUI) {
    return;
  }

  ctx.ui.pasteToEditor(`${attachmentMarker(pendingImage.id)} `);
  ctx.ui.notify(successMessage, "info");
}

function buildRecentImageEmptyStateMessage(
  searchedDirectories: readonly string[],
  cacheDirectory: string,
  cacheEnabled: boolean,
): string {
  const searched =
    searchedDirectories.length > 0
      ? searchedDirectories.join("; ")
      : "No directories configured";

  const cacheMessage = cacheEnabled
    ? `Submitted clipboard images are cached in: ${cacheDirectory}`
    : `Clipboard-image caching is disabled by ${RECENT_IMAGE_CACHE_ENABLED_ENV_VAR}.`;

  return sanitizeTerminalText([
    `No recent images found. Searched: ${searched}`,
    cacheMessage,
    `Set ${RECENT_IMAGE_ENV_VAR} to a semicolon-separated list of directories to override defaults.`,
    `Set ${RECENT_IMAGE_CACHE_DIR_ENV_VAR} to customize the cache directory.`,
  ].join(" "));
}

async function loadDraftImageConfirmationModule(): Promise<DraftImageConfirmationModule> {
  return loadModule<DraftImageConfirmationModule>(
    "draft-image-confirmation",
    () => import("./draft-image-confirmation.js"),
  );
}

async function confirmDraftImage(
  ctx: PasteContext,
  image: ClipboardImage,
  label: string,
  logger: DebugLogger,
): Promise<boolean> {
  const module = await loadDraftImageConfirmationModule();
  return module.confirmDraftImageAttachment(ctx, image, { label, logger });
}

export default function imageToolsExtension(pi: ExtensionAPI): void {
  const config = loadImageToolsConfig();
  if (!config.enabled) {
    return;
  }
  const logger = DebugLogger.create(config);
  const pendingImages: PendingImage[] = [];

  logger.log("extension.initialize", {
    debug: config.debug,
    pasteImageShortcutsConfigured: config.shortcuts.pasteImage !== undefined,
  });

  pi.on("session_start", async (_event, ctx) => {
    try {
      const { setActiveTerminalImageSettingsCwd } = await import("./terminal-image-width.js");
      setActiveTerminalImageSettingsCwd(ctx.cwd);
      await ensurePreviewRegistrations(pi, logger);
    } catch (error) {
      logger.log("preview.lazy_registration_failed", { error: getErrorMessage(error) });
    }
  });

  const pasteImageFromClipboard = async (ctx: PasteContext): Promise<void> => {
    if (!ctx.hasUI) {
      return;
    }

    try {
      const { readClipboardImage } = await loadModule<ClipboardModule>("clipboard", () => import("./clipboard.js"));
      const image = await readClipboardImage();
      if (!image) {
        ctx.ui.notify("No image found in clipboard.", "warning");
        return;
      }

      const confirmed = await confirmDraftImage(ctx, image, "Clipboard image", logger);
      if (!confirmed) {
        ctx.ui.notify("Clipboard image was not attached.", "info");
        return;
      }

      queueImageAttachment(
        ctx,
        pendingImages,
        image,
        "Verified clipboard image attached to draft. Delete the marker to discard it.",
        { cacheForRecentPicker: true },
      );
    } catch (error) {
      ctx.ui.notify(`Image paste failed: ${getErrorMessage(error)}`, "warning");
    }
  };

  const pasteImageFromRecent = async (ctx: PasteContext): Promise<void> => {
    if (!ctx.hasUI) {
      ctx.ui.notify("/paste-image recent requires interactive TUI mode.", "warning");
      return;
    }

    try {
      const {
        discoverRecentImages,
        formatRecentImageLabel,
        getRecentImageCacheDirectory,
        isRecentImageCacheEnabled,
        loadRecentImage,
      } = await loadModule<RecentImagesModule>("recent-images", () => import("./recent-images.js"));
      const discovery = discoverRecentImages();
      if (discovery.candidates.length === 0) {
        ctx.ui.notify(
          buildRecentImageEmptyStateMessage(
            discovery.searchedDirectories,
            getRecentImageCacheDirectory(),
            isRecentImageCacheEnabled(),
          ),
          "warning",
        );
        return;
      }

      const options = discovery.candidates.map((candidate, index) => {
        const rank = String(index + 1).padStart(2, "0");
        return `${rank}. ${formatRecentImageLabel(candidate)}`;
      });

      const selectedOption = await ctx.ui.select("Select a recent image", options);
      if (!selectedOption) {
        return;
      }

      const selectedIndex = options.indexOf(selectedOption);
      if (selectedIndex === -1) {
        ctx.ui.notify("Selected image no longer exists in the recent list. Please retry.", "warning");
        return;
      }

      const selectedCandidate = discovery.candidates[selectedIndex];
      const selectedImage = loadRecentImage(selectedCandidate);
      const selectedDisplayName = sanitizeTerminalText(selectedCandidate.name);

      const confirmed = await confirmDraftImage(
        ctx,
        selectedImage,
        selectedDisplayName,
        logger,
      );
      if (!confirmed) {
        ctx.ui.notify("Recent image was not attached.", "info");
        return;
      }

      queueImageAttachment(
        ctx,
        pendingImages,
        selectedImage,
        `Verified recent image attached: ${selectedDisplayName}. Delete the marker to discard it.`,
      );
    } catch (error) {
      ctx.ui.notify(`Recent image picker failed: ${getErrorMessage(error)}`, "warning");
    }
  };

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") {
      return { action: "continue" as const };
    }

    const submittedImages = extractImagePayloads(event.images);
    if (event.source === "interactive" && submittedImages.length > 0) {
      const module = await loadDraftImageConfirmationModule();
      const confirmed = await module.confirmImagePayloadsBeforeSubmit(
        ctx,
        submittedImages,
        { label: submittedImages.length === 1 ? "Attached image" : "Attached images", logger },
      );
      if (!confirmed) {
        if (ctx.hasUI) {
          ctx.ui.setEditorText(event.text);
          ctx.ui.notify("Image submission cancelled. Reattach the image when ready.", "warning");
        }
        return { action: "handled" as const };
      }
    }

    if (pendingImages.length === 0) {
      return { action: "continue" as const };
    }

    const submission = resolvePendingImageSubmission(event.text, pendingImages);
    pendingImages.length = 0;
    if (submission.images.length === 0) {
      return submission.text === event.text
        ? { action: "continue" as const }
        : {
            action: "transform" as const,
            text: submission.text,
            images: event.images,
          };
    }

    for (const image of submission.images) {
      if (!image.cacheForRecentPicker) {
        continue;
      }
      void cacheImageForRecentPicker(ctx, {
        bytes: new Uint8Array(Buffer.from(image.data, "base64")),
        mimeType: image.mimeType,
      });
    }

    const imagePayloads = submission.images.map(
      ({ id: _id, cacheForRecentPicker: _cache, ...image }) => image,
    );
    return {
      action: "transform" as const,
      text: submission.text,
      images: [...(event.images ?? []), ...imagePayloads],
    };
  });

  registerImagePasteKeybindings(pi, pasteImageFromClipboard, { config, logger });
  registerPasteImageCommand(pi, {
    fromClipboard: pasteImageFromClipboard,
    fromRecent: pasteImageFromRecent,
  });
}
