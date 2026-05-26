import fs from "node:fs";

export function parseArgs(argv) {
  const opts = {
    app: "/Applications/Termius.app",
    out: "termius-local-export",
    port: 9222,
    launch: false,
    includeSecrets: false,
    writeRawDecrypted: false,
    keepEncrypted: false,
    dbNames: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--version" || arg === "-v") {
      opts.version = true;
    } else if (arg === "--app") {
      opts.app = takeValue(argv, ++i, arg);
    } else if (arg === "--out" || arg === "-o") {
      opts.out = takeValue(argv, ++i, arg);
    } else if (arg === "--port") {
      opts.port = Number(takeValue(argv, ++i, arg));
    } else if (arg === "--launch") {
      opts.launch = true;
    } else if (arg === "--input") {
      opts.input = takeValue(argv, ++i, arg);
    } else if (arg === "--include-secrets") {
      opts.includeSecrets = true;
    } else if (arg === "--write-raw-decrypted") {
      opts.writeRawDecrypted = true;
    } else if (arg === "--keep-encrypted") {
      opts.keepEncrypted = true;
    } else if (arg === "--no-keep-encrypted") {
      opts.keepEncrypted = false;
    } else if (arg === "--local-key-file") {
      opts.localKeyFile = takeValue(argv, ++i, arg);
    } else if (arg === "--db-name") {
      opts.dbNames.push(takeValue(argv, ++i, arg));
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
    throw new Error("--port must be an integer from 1 to 65535");
  }

  return opts;
}

function takeValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

export function usage() {
  return `Usage:
  termius-local-export --launch --include-secrets
  termius-local-export --input termius-local-export/encrypted-indexeddb.json --include-secrets

Options:
  --app PATH              Termius.app path. Default: /Applications/Termius.app
  --out, -o DIR           Output directory. Default: termius-local-export
  --port N                Chrome DevTools Protocol port. Default: 9222
  --launch                Launch Termius with --remote-debugging-port when needed
  --input FILE            Decrypt an existing encrypted IndexedDB export
  --include-secrets       Include passwords and private keys in outputs
  --write-raw-decrypted   Also write decrypted-indexeddb.json
  --keep-encrypted        Keep encrypted-indexeddb.json after export
  --local-key-file FILE   Read Termius localKey from a file instead of Keychain
  --db-name NAME          Export a specific IndexedDB name; may be repeated
  --version, -v           Show version
  --help, -h              Show this help
`;
}

export function version() {
  const packageJson = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return packageJson.version;
}
