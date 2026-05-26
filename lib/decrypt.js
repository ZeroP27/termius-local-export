import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const childScript = path.join(here, "decrypt-child.cjs");

export async function decryptIndexedDB({
  termius,
  encryptedPath,
  outDir,
  localKeyFile,
  writeRawDecrypted,
  runTermiusNodeImpl = runTermiusNode,
  tmpDir = os.tmpdir(),
}) {
  const decryptedTempDir = fs.mkdtempSync(path.join(tmpDir, "termius-local-export-"));
  const decryptedTemp = path.join(decryptedTempDir, "decrypted.json");
  const args = [
    childScript,
    "--input",
    encryptedPath,
    "--decrypted-temp",
    decryptedTemp,
    "--keytar-module",
    termius.keytarModule,
    "--libtermius-module",
    termius.libtermiusModule,
    "--service-name",
    path.basename(termius.executable),
  ];

  if (writeRawDecrypted) {
    args.push("--raw-output", path.join(outDir, "decrypted-indexeddb.json"));
  }
  if (localKeyFile) {
    args.push("--local-key-file", localKeyFile);
  }

  try {
    const result = await runTermiusNodeImpl(termius.executable, args);
    const summary = JSON.parse(result.stdout.trim());
    const decrypted = JSON.parse(fs.readFileSync(decryptedTemp, "utf8"));
    return {
      decrypted,
      localKeySource: summary.localKeySource,
    };
  } finally {
    fs.rmSync(decryptedTempDir, { recursive: true, force: true });
  }
}

function runTermiusNode(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Termius Electron child exited with status ${code}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
