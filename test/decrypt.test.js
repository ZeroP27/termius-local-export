import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { decryptIndexedDB } from "../lib/decrypt.js";

test("removes decrypted temp directory after successful decryption", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "termius-decrypt-test-"));
  const encryptedPath = path.join(tmpRoot, "encrypted.json");
  fs.writeFileSync(encryptedPath, "{}\n");

  try {
    const result = await decryptIndexedDB({
      termius: fakeTermius(),
      encryptedPath,
      outDir: tmpRoot,
      localKeyFile: null,
      writeRawDecrypted: false,
      tmpDir: tmpRoot,
      runTermiusNodeImpl: async (_executable, args) => {
        fs.writeFileSync(childArg(args, "--decrypted-temp"), '{"databases":[]}\n');
        return { stdout: '{"localKeySource":"test"}\n', stderr: "" };
      },
    });

    assert.deepEqual(result.decrypted, { databases: [] });
    assert.equal(result.localKeySource, "test");
    assertNoDecryptTemps(tmpRoot);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("removes decrypted temp directory when child decryption fails", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "termius-decrypt-test-"));
  const encryptedPath = path.join(tmpRoot, "encrypted.json");
  fs.writeFileSync(encryptedPath, "{}\n");

  try {
    await assert.rejects(
      decryptIndexedDB({
        termius: fakeTermius(),
        encryptedPath,
        outDir: tmpRoot,
        localKeyFile: null,
        writeRawDecrypted: false,
        tmpDir: tmpRoot,
        runTermiusNodeImpl: async (_executable, args) => {
          fs.writeFileSync(childArg(args, "--decrypted-temp"), '{"secret":"plaintext"}\n');
          throw new Error("child failed");
        },
      }),
      /child failed/,
    );

    assertNoDecryptTemps(tmpRoot);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function fakeTermius() {
  return {
    executable: "/Applications/Termius.app/Contents/MacOS/Termius",
    keytarModule: "/Applications/Termius.app/keytar",
    libtermiusModule: "/Applications/Termius.app/libtermius",
  };
}

function childArg(args, flag) {
  const index = args.indexOf(flag);
  assert.notEqual(index, -1);
  return args[index + 1];
}

function assertNoDecryptTemps(dir) {
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.startsWith("termius-local-export-")),
    [],
  );
}
