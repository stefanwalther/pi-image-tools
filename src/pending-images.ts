import { randomUUID } from "node:crypto";

const PENDING_IMAGE_ID_LENGTH = 12;
const ATTACHMENT_MARKER_PATTERN = /\[󰈟 Image Attached #([0-9a-f]{12})\]/gi;

export interface ImagePayload {
  type: "image";
  data: string;
  mimeType: string;
}

export interface PendingImage extends ImagePayload {
  id: string;
  cacheForRecentPicker: boolean;
}

export interface PendingImageSubmission {
  text: string;
  images: PendingImage[];
}

export function attachmentMarker(id: string): string {
  return `[󰈟 Image Attached #${id}]`;
}

export function createPendingImage(
  payload: ImagePayload,
  cacheForRecentPicker: boolean,
  existingImages: readonly PendingImage[],
): PendingImage {
  const existingIds = new Set(existingImages.map((image) => image.id));
  let id: string;
  do {
    id = randomUUID().replace(/-/g, "").slice(0, PENDING_IMAGE_ID_LENGTH);
  } while (existingIds.has(id));

  return {
    ...payload,
    id,
    cacheForRecentPicker,
  };
}

export function resolvePendingImageSubmission(
  text: string,
  pendingImages: readonly PendingImage[],
): PendingImageSubmission {
  const pendingById = new Map(
    pendingImages.map((image) => [image.id.toLowerCase(), image] as const),
  );
  const selectedIds = new Set<string>();
  const images: PendingImage[] = [];

  for (const match of text.matchAll(ATTACHMENT_MARKER_PATTERN)) {
    const id = match[1]?.toLowerCase();
    if (!id || selectedIds.has(id)) {
      continue;
    }

    const image = pendingById.get(id);
    if (!image) {
      continue;
    }

    selectedIds.add(id);
    images.push(image);
  }

  const cleanedText = text
    .replace(ATTACHMENT_MARKER_PATTERN, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text: cleanedText, images };
}
