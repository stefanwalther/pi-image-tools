export function sanitizeTerminalText(value: string): string {
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (character === "\t" || character === "\n" || character === "\r") {
      sanitized += " ";
    } else if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) {
      sanitized += "�";
    } else {
      sanitized += character;
    }
  }
  return sanitized;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return sanitizeTerminalText(error.message);
  }

  return "Unknown error";
}

export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
