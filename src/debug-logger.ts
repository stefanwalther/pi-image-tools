import { chmodSync, mkdirSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

import { getExtensionRoot, type ImageToolsConfig } from "./config.js";
const DEBUG_DIRECTORY_NAME = "debug";
const DEBUG_LOG_FILE_NAME = "debug.log";
const SECRET_KEYS = /api[_-]?key|authorization|token|secret|password/i;

type DebugFields = Record<string, unknown>;

interface DebugLoggerCreateOptions {
  extensionRoot?: string;
}

function redactFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactFields(entry));
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      output[key] = SECRET_KEYS.test(key) ? "[REDACTED]" : redactFields(nestedValue);
    }
    return output;
  }
  return value;
}

export class DebugLogger {
  private readonly debugDirectory: string | undefined;
  private readonly logPath: string | undefined;
  private debugDirectoryReady = false;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(private readonly enabled: boolean, extensionRoot = getExtensionRoot()) {
    this.debugDirectory = enabled ? join(extensionRoot, DEBUG_DIRECTORY_NAME) : undefined;
    this.logPath = this.debugDirectory ? join(this.debugDirectory, DEBUG_LOG_FILE_NAME) : undefined;
  }

  static create(config: ImageToolsConfig, options: DebugLoggerCreateOptions = {}): DebugLogger {
    return new DebugLogger(config.debug, options.extensionRoot);
  }

  log(event: string, fields: DebugFields = {}): void {
    if (!this.enabled || !this.logPath) {
      return;
    }

    try {
      const redactedFields = redactFields(fields) as DebugFields;
      const line = `${JSON.stringify({ timestamp: new Date().toISOString(), event, ...redactedFields })}\n`;
      this.writeQueue = this.writeQueue.then(
        () => this.appendLine(line),
        () => this.appendLine(line),
      );
      void this.writeQueue.catch(() => undefined);
    } catch (error) {
      // Debug logging must never affect extension behavior; the write queue
      // is left untouched so subsequent log calls continue to drain normally.
      void error;
    }
  }

  flush(): Promise<void> {
    return this.writeQueue.catch(() => undefined);
  }

  private async appendLine(line: string): Promise<void> {
    if (!this.logPath) {
      return;
    }

    this.ensureDebugDirectory();
    await appendFile(this.logPath, line, {
      encoding: "utf-8",
      flag: "a",
      mode: 0o600,
    });
    chmodSync(this.logPath, 0o600);
  }

  private ensureDebugDirectory(): void {
    if (this.debugDirectoryReady || !this.debugDirectory) {
      return;
    }

    mkdirSync(this.debugDirectory, { recursive: true, mode: 0o700 });
    chmodSync(this.debugDirectory, 0o700);
    this.debugDirectoryReady = true;
  }
}
