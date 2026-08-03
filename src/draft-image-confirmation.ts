import type { Component } from "@earendil-works/pi-tui";
import { Container, Key, matchesKey, Text } from "@earendil-works/pi-tui";

import type { DebugLogger } from "./debug-logger.js";
import { getErrorMessage } from "./errors.js";
import {
  buildPreviewItems,
  createImagePreviewComponent,
  MAX_IMAGES_PER_PREVIEW,
  previewItemsCanRenderVisually,
  type ImagePayload,
  type ImagePreviewItem,
} from "./image-preview.js";
import type { ClipboardImage, PasteContext } from "./types.js";

export interface ConfirmPreviewItemsOptions {
  label?: string;
}

export interface ConfirmDraftImageOptions extends ConfirmPreviewItemsOptions {
  logger?: DebugLogger;
}

export async function confirmPreviewItems(
  ctx: PasteContext,
  previewItems: readonly ImagePreviewItem[],
  options: ConfirmPreviewItemsOptions = {},
): Promise<boolean> {
  if (ctx.mode !== "tui" || previewItems.length === 0) {
    return false;
  }

  const label = options.label ?? "Image";
  const result = await ctx.ui.custom<boolean>((_tui, theme, _keybindings, done) => {
    const container = new Container();
    container.addChild(
      new Text(
        theme.fg("warning", theme.bold(`NOT SENT — verify ${label.toLowerCase()}`)),
        1,
        0,
      ),
    );
    container.addChild(
      createImagePreviewComponent(previewItems, theme, `${label} draft preview`),
    );
    container.addChild(
      new Text(
        `${theme.fg("success", "Enter attach")} · ${theme.fg("muted", "Esc cancel")}`,
        1,
        1,
      ),
    );

    const component: Component = {
      render: (width) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data) => {
        if (matchesKey(data, Key.enter)) {
          done(true);
        } else if (
          matchesKey(data, Key.escape) ||
          matchesKey(data, Key.ctrl("c")) ||
          matchesKey(data, Key.ctrl("d"))
        ) {
          done(false);
        }
      },
    };
    return component;
  });

  return result === true;
}

export async function confirmImagePayloadsBeforeSubmit(
  ctx: PasteContext,
  images: readonly ImagePayload[],
  options: ConfirmDraftImageOptions = {},
): Promise<boolean> {
  if (ctx.mode !== "tui") {
    if (ctx.hasUI) {
      ctx.ui.notify("Image attachment requires interactive TUI preview confirmation.", "warning");
    }
    return false;
  }

  if (images.length > MAX_IMAGES_PER_PREVIEW) {
    ctx.ui.notify(
      `Image attachment rejected because visual confirmation supports at most ${MAX_IMAGES_PER_PREVIEW} images per submission.`,
      "warning",
    );
    return false;
  }

  try {
    const previewItems = await buildPreviewItems(images, {
      cwd: ctx.cwd,
      logger: options.logger,
    });
    if (!previewItemsCanRenderVisually(previewItems)) {
      ctx.ui.notify(
        "Image was not attached because this terminal cannot render a visual pre-send preview.",
        "warning",
      );
      return false;
    }

    return confirmPreviewItems(ctx, previewItems, options);
  } catch (error) {
    ctx.ui.notify(`Image preview rejected: ${getErrorMessage(error)}`, "warning");
    return false;
  }
}

export async function confirmDraftImageAttachment(
  ctx: PasteContext,
  image: ClipboardImage,
  options: ConfirmDraftImageOptions = {},
): Promise<boolean> {
  return confirmImagePayloadsBeforeSubmit(
    ctx,
    [{
      type: "image",
      data: Buffer.from(image.bytes).toString("base64"),
      mimeType: image.mimeType,
    }],
    options,
  );
}
