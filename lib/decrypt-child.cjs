#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const encrypted = JSON.parse(fs.readFileSync(opts.input, "utf8"));
  const localKey = await loadLocalKey(opts, encrypted);
  const cryptor = createLocalCryptor(opts.libtermiusModule, localKey);
  const decrypted = decryptValue(encrypted, cryptor);

  if (opts.rawOutput) {
    writePrivateFile(opts.rawOutput, `${JSON.stringify(decrypted, null, 2)}\n`);
  }

  writePrivateFile(opts.decryptedTemp, `${JSON.stringify(decrypted)}\n`);
  process.stdout.write(
    `${JSON.stringify({
      decryptedTemp: opts.decryptedTemp,
      localKeySource: opts.localKeySource || "keychain",
    })}\n`,
  );
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--input") opts.input = take(argv, ++i, arg);
    else if (arg === "--decrypted-temp") opts.decryptedTemp = take(argv, ++i, arg);
    else if (arg === "--raw-output") opts.rawOutput = take(argv, ++i, arg);
    else if (arg === "--keytar-module") opts.keytarModule = take(argv, ++i, arg);
    else if (arg === "--libtermius-module") opts.libtermiusModule = take(argv, ++i, arg);
    else if (arg === "--service-name") opts.serviceName = take(argv, ++i, arg);
    else if (arg === "--local-key-file") opts.localKeyFile = take(argv, ++i, arg);
    else throw new Error(`unknown child argument: ${arg}`);
  }

  for (const key of ["input", "decryptedTemp", "keytarModule", "libtermiusModule", "serviceName"]) {
    if (!opts[key]) throw new Error(`missing child option: --${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
  }
  return opts;
}

function take(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

async function loadLocalKey(opts, encrypted) {
  if (opts.localKeyFile) {
    opts.localKeySource = "local-key-file";
    return fs.readFileSync(opts.localKeyFile, "utf8").trim();
  }
  if (process.env.TERMIUS_LOCAL_KEY) {
    opts.localKeySource = "TERMIUS_LOCAL_KEY";
    return process.env.TERMIUS_LOCAL_KEY.trim();
  }

  const fromKeychain = await loadLocalKeyFromKeychain(opts);
  if (fromKeychain) {
    opts.localKeySource = "keychain";
    return fromKeychain;
  }

  const fromIndexedDB = findLocalKeyInExport(encrypted);
  if (fromIndexedDB) {
    opts.localKeySource = "indexeddb";
    return fromIndexedDB;
  }

  throw new Error(
    "Cannot find Termius localKey. Grant Keychain access to Termius, or provide TERMIUS_LOCAL_KEY / --local-key-file.",
  );
}

async function loadLocalKeyFromKeychain(opts) {
  let keytar;
  try {
    keytar = require(opts.keytarModule);
  } catch {
    return null;
  }

  const services = [
    opts.serviceName,
    `${opts.serviceName} (MAS)`,
    "Termius",
    "Termius (MAS)",
    "termius",
    "com.termius-dmg.mac",
  ];

  for (const service of [...new Set(services)]) {
    try {
      const value = await keytar.getPassword(service, "localKey");
      if (looksLikeLocalKey(value)) return value;
    } catch {
      // Try the next service name.
    }
  }
  return null;
}

function findLocalKeyInExport(root) {
  let found = null;
  const seen = new WeakSet();

  function visit(value, keyName = "") {
    if (found) return;
    if (typeof value === "string" && keyName === "localKey" && looksLikeLocalKey(value)) {
      found = value;
      return;
    }
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    for (const [key, item] of Object.entries(value)) visit(item, key);
  }

  visit(root);
  return found;
}

function looksLikeLocalKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9+/=]{32,}$/.test(value);
}

function createLocalCryptor(libtermiusModule, localKey) {
  const { crypto } = require(libtermiusModule);
  crypto.init();
  const system = crypto.systems.FromEncryptionKey(Buffer.from(localKey, "base64"));

  return {
    decrypt(value) {
      const decrypted = system.decrypt(Buffer.from(value, "base64"));
      if (!decrypted) return null;
      return decrypted.toString();
    },
  };
}

function decryptValue(value, cryptor) {
  if (typeof value === "string") return tryDecryptString(value, cryptor);
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => decryptValue(item, cryptor));

  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = decryptValue(item, cryptor);
  }
  return out;
}

function tryDecryptString(value, cryptor) {
  if (!looksEncrypted(value)) return value;
  try {
    // decrypt() returns null when the auth tag fails (wrong key, or the string
    // was never encrypted) and "" when the ciphertext authenticates to empty
    // plaintext (e.g. a blank password). Only null is a failure — keep a valid
    // empty result instead of falling back to the raw encrypted blob.
    const decrypted = cryptor.decrypt(value);
    if (decrypted === null || !looksTextual(decrypted)) return value;
    return decrypted;
  } catch {
    return value;
  }
}

function looksEncrypted(value) {
  if (value.length < 24 || value.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function looksTextual(value) {
  if (value.length === 0) return true;
  let printable = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) printable += 1;
  }
  return printable / value.length > 0.95;
}

function writePrivateFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
