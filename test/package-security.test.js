import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const packagePath = fileURLToPath(new URL("../package.json", import.meta.url));
const lockPath = fileURLToPath(new URL("../package-lock.json", import.meta.url));

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("published package has no install lifecycle hooks", () => {
  const manifest = readJson(packagePath);

  for (const hook of [
    "preinstall",
    "install",
    "postinstall",
    "prepublish",
    "prepare",
    "prepack",
    "postpack",
  ]) {
    assert.equal(
      manifest.scripts?.[hook],
      undefined,
      `${hook} must not execute code during package installation`,
    );
  }
});

test("lockfile does not mark the root package as having an install script", () => {
  const lock = readJson(lockPath);
  assert.notEqual(lock.packages?.[""]?.hasInstallScript, true);
});
