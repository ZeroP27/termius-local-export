import fs from "node:fs";
import path from "node:path";
import { parseArgs, usage, version } from "./args.js";
import { exportIndexedDB } from "./cdp.js";
import { decryptIndexedDB } from "./decrypt.js";
import { buildExportFiles } from "./format.js";
import { ensurePrivateDir, resolveTermiusPaths } from "./paths.js";

export async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(usage());
    return;
  }
  if (opts.version) {
    process.stdout.write(`${version()}\n`);
    return;
  }

  const termius = resolveTermiusPaths(path.resolve(opts.app));
  const outDir = path.resolve(opts.out);
  ensurePrivateDir(outDir);

  let encryptedPath = opts.input ? path.resolve(opts.input) : path.join(outDir, "encrypted-indexeddb.json");
  let cdpSummary = null;

  if (!opts.input) {
    cdpSummary = await exportIndexedDB({
      termius,
      port: opts.port,
      outFile: encryptedPath,
      launch: opts.launch,
      dbNames: opts.dbNames,
    });
  } else if (!fs.existsSync(encryptedPath)) {
    throw new Error(`input file not found: ${encryptedPath}`);
  }

  const { decrypted, localKeySource } = await decryptIndexedDB({
    termius,
    encryptedPath,
    outDir,
    localKeyFile: opts.localKeyFile ? path.resolve(opts.localKeyFile) : null,
    writeRawDecrypted: opts.writeRawDecrypted,
  });

  const exportSummary = buildExportFiles({
    decrypted,
    outDir,
    includeSecrets: opts.includeSecrets,
  });

  if (!opts.keepEncrypted && !opts.input) {
    fs.rmSync(encryptedPath, { force: true });
    encryptedPath = null;
  }

  const summary = {
    outDir,
    encryptedIndexedDB: encryptedPath,
    localKeySource,
    includeSecrets: opts.includeSecrets,
    launchedTermius: cdpSummary?.launched || false,
    targetUrl: cdpSummary?.targetUrl || null,
    ...exportSummary,
  };

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
