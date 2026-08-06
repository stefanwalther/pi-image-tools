const PREFERRED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
] as const;

const MIME_TYPE_TO_EXTENSION = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/bmp", "bmp"],
  ["image/tiff", "tiff"],
]);

const EXTENSION_TO_MIME_TYPE = new Map<string, string>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
]);

export const SUPPORTED_IMAGE_MIME_TYPES: readonly string[] = PREFERRED_IMAGE_MIME_TYPES;

const MIME_TYPE_ALIASES: ReadonlyMap<string, string> = new Map([
  ["image/jpg", "image/jpeg"],
  ["image/pjpeg", "image/jpeg"],
  ["image/x-png", "image/png"],
  ["image/x-bmp", "image/bmp"],
  ["image/x-ms-bmp", "image/bmp"],
  ["image/tif", "image/tiff"],
]);

export function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? mimeType.toLowerCase();
}

export function canonicalizeImageMimeType(mimeType: string): string {
  const normalized = normalizeMimeType(mimeType);
  return MIME_TYPE_ALIASES.get(normalized) ?? normalized;
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return Buffer.from(bytes.subarray(start, end)).toString("ascii");
}

export function detectImageMimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (bytes.length >= 3 && startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (bytes.length >= 6) {
    const header = ascii(bytes, 0, 6);
    if (header === "GIF87a" || header === "GIF89a") {
      return "image/gif";
    }
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 2 && ascii(bytes, 0, 2) === "BM") {
    return "image/bmp";
  }
  if (
    bytes.length >= 4 &&
    (startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a]))
  ) {
    return "image/tiff";
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12).toLowerCase();
    if (brand === "avif" || brand === "avis") {
      return "image/avif";
    }
    if (["heic", "heix", "hevc", "hevx"].includes(brand)) {
      return "image/heic";
    }
    if (brand === "mif1" || brand === "msf1") {
      return "image/heif";
    }
  }

  return null;
}

export function assertImageBytesMatchMimeType(
  bytes: Uint8Array,
  declaredMimeType: string,
  label: string,
): string {
  const canonicalMimeType = canonicalizeImageMimeType(declaredMimeType);
  const detectedMimeType = detectImageMimeType(bytes);
  if (!detectedMimeType) {
    throw new Error(`${label} does not have a recognized raster-image signature.`);
  }

  const heifFamily = new Set(["image/heic", "image/heif"]);
  const matches =
    detectedMimeType === canonicalMimeType ||
    (heifFamily.has(detectedMimeType) && heifFamily.has(canonicalMimeType));
  if (!matches) {
    throw new Error(
      `${label} byte signature ${detectedMimeType} does not match declared MIME type ${canonicalMimeType}.`,
    );
  }

  return canonicalMimeType;
}

export function selectPreferredImageMimeType(mimeTypes: readonly string[]): string | null {
  const normalized = mimeTypes
    .map((mimeType) => mimeType.trim())
    .filter((mimeType) => mimeType.length > 0)
    .map((mimeType) => ({ raw: mimeType, normalized: normalizeMimeType(mimeType) }));

  for (const preferredMimeType of SUPPORTED_IMAGE_MIME_TYPES) {
    const match = normalized.find((mimeType) => mimeType.normalized === preferredMimeType);
    if (match) {
      return match.raw;
    }
  }

  const firstImage = normalized.find((mimeType) => mimeType.normalized.startsWith("image/"));
  return firstImage?.raw ?? null;
}

export function mimeTypeToExtension(mimeType: string, fallbackExtension = "png"): string {
  return MIME_TYPE_TO_EXTENSION.get(normalizeMimeType(mimeType)) ?? fallbackExtension;
}

export function extensionToMimeType(fileNameOrExtension: string): string | null {
  const extension = fileNameOrExtension.startsWith(".")
    ? fileNameOrExtension.toLowerCase()
    : `.${fileNameOrExtension.toLowerCase()}`;

  return EXTENSION_TO_MIME_TYPE.get(extension) ?? null;
}
