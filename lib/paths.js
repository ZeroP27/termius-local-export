import fs from "node:fs";
import path from "node:path";

export function resolveTermiusPaths(appPath) {
  const executable = path.join(appPath, "Contents", "MacOS", "Termius");
  const resources = path.join(appPath, "Contents", "Resources");
  const unpackedModules = path.join(resources, "app.asar.unpacked", "node_modules");
  const appAsar = path.join(resources, "app.asar");

  if (!fs.existsSync(executable)) {
    throw new Error(`Termius executable not found: ${executable}`);
  }
  if (!fs.existsSync(unpackedModules)) {
    throw new Error(`Termius unpacked node_modules not found: ${unpackedModules}`);
  }

  return {
    appPath,
    executable,
    resources,
    appAsar,
    unpackedModules,
    keytarModule: path.join(unpackedModules, "@termius", "keytar"),
    libtermiusModule: path.join(unpackedModules, "@termius", "libtermius"),
  };
}

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

export function writePrivateFile(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { mode });
  fs.chmodSync(file, mode);
}
