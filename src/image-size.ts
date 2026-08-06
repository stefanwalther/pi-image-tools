export const IMAGE_TOOLS_MAX_IMAGE_BYTES_ENV_VAR = "PI_IMAGE_TOOLS_MAX_IMAGE_BYTES";
export const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_BASE64_METADATA_OR_WHITESPACE_CHARS = 1_024;

function parseMaxImageBytes(environment: NodeJS.ProcessEnv): number {
  const rawValue = environment[IMAGE_TOOLS_MAX_IMAGE_BYTES_ENV_VAR]?.trim();
  if (!rawValue) {
    return DEFAULT_MAX_IMAGE_BYTES;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(
      `${IMAGE_TOOLS_MAX_IMAGE_BYTES_ENV_VAR} must be a positive byte count when set.`,
    );
  }

  return Math.floor(parsed);
}

export function getMaxImageBytes(environment: NodeJS.ProcessEnv = process.env): number {
  return parseMaxImageBytes(environment);
}

export function formatByteLimit(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ["KB", "MB", "GB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

export function assertImageWithinByteLimit(
  sizeBytes: number,
  label: string,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  const maxImageBytes = getMaxImageBytes(environment);
  if (sizeBytes > maxImageBytes) {
    throw new Error(
      `${label} is too large (${formatByteLimit(sizeBytes)}). The pi-image-tools limit is ${formatByteLimit(maxImageBytes)}. Set ${IMAGE_TOOLS_MAX_IMAGE_BYTES_ENV_VAR} to a larger byte count if needed.`,
    );
  }
}

export function assertBase64InputWithinByteLimit(
  base64Data: string,
  label: string,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  const maxImageBytes = getMaxImageBytes(environment);
  const maxEncodedDataChars = Math.ceil(maxImageBytes / 3) * 4;
  const maxInputChars = maxEncodedDataChars + MAX_BASE64_METADATA_OR_WHITESPACE_CHARS;
  if (base64Data.length > maxInputChars) {
    throw new Error(
      `${label} encoded payload is too large to normalize safely. The pi-image-tools decoded-image limit is ${formatByteLimit(maxImageBytes)}.`,
    );
  }
}

export function normalizeBase64Data(base64Data: string): string {
  let normalized = base64Data.trim();
  if (/^data:/i.test(normalized)) {
    const commaIndex = normalized.indexOf(",");
    const metadata = commaIndex >= 0 ? normalized.slice(5, commaIndex) : "";
    if (commaIndex < 0 || !/;base64$/i.test(metadata.trim())) {
      throw new Error("Image payload must contain valid base64 data.");
    }
    normalized = normalized.slice(commaIndex + 1);
  }

  return normalized.replace(/\s/g, "");
}

export function getBase64DecodedByteLength(base64Data: string): number {
  const normalized = normalizeBase64Data(base64Data);
  if (normalized.length === 0) {
    return 0;
  }

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw new Error("Image payload must contain valid base64 data.");
  }

  const paddingLength = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  const dataLength = normalized.length - paddingLength;
  const remainder = dataLength % 4;
  const hasValidPadding =
    paddingLength === 0
      ? remainder !== 1
      : normalized.length % 4 === 0 && remainder === 4 - paddingLength;
  if (!hasValidPadding) {
    throw new Error("Image payload must contain valid base64 data.");
  }

  return Math.floor((dataLength * 3) / 4);
}

