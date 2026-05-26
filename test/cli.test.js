import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs, version } from "../lib/args.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.join(here, "..", "bin", "termius-local-export.js");

test("prints CLI version without resolving Termius app paths", () => {
  const result = spawnSync(process.execPath, [binPath, "--version"], { encoding: "utf8" });

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `${version()}\n`);
});

test("exits non-zero and writes stderr for invalid arguments", () => {
  const result = spawnSync(process.execPath, [binPath, "--bad-flag"], { encoding: "utf8" });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /unknown argument: --bad-flag/);
});

test("removes encrypted IndexedDB exports by default", () => {
  assert.equal(parseArgs([]).keepEncrypted, false);
  assert.equal(parseArgs(["--keep-encrypted"]).keepEncrypted, true);
  assert.equal(parseArgs(["--keep-encrypted", "--no-keep-encrypted"]).keepEncrypted, false);
});
