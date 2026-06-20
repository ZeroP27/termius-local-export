import fs from "node:fs";
import path from "node:path";
import { ensurePrivateDir, writePrivateFile } from "./paths.js";

export function collectEntities(root) {
  const byEntityName = collectByEntityName(root);
  if (byEntityName.hosts.length > 0) return byEntityName;

  const byStores = collectByStores(root);
  if (byStores && byStores.hosts.length > 0) return byStores;

  return byEntityName;
}

// Legacy layout: entities tagged with an `entityName` field and nested inline.
function collectByEntityName(root) {
  const entities = {
    hosts: [],
    identities: new Map(),
    sshKeys: new Map(),
  };
  const seen = new WeakSet();

  walk(root, (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);

    if (value.entityName === "host" && value.address) {
      entities.hosts.push(value);
    } else if (value.entityName === "identity") {
      for (const id of entityIds(value)) entities.identities.set(id, value);
    } else if (value.entityName === "sshKey") {
      for (const id of entityIds(value)) entities.sshKeys.set(id, value);
    }

    return true;
  });

  return entities;
}

// Current layout: entities live in dedicated IndexedDB stores and reference each
// other by { id, local_id }. Resolve hosts -> ssh_configs -> ssh_identities -> keys.
function collectByStores(root) {
  if (!root || !Array.isArray(root.databases)) return null;

  const storeRecords = (dbName, storeName = dbName) => {
    const db = root.databases.find((entry) => entry?.name === dbName);
    const store = db?.stores?.[storeName];
    return Array.isArray(store) ? store : [];
  };

  const indexByIds = (records) => {
    const map = new Map();
    for (const record of records) {
      const value = record?.value;
      if (!value || typeof value !== "object") continue;
      for (const id of entityIds(value)) map.set(id, value);
    }
    return map;
  };

  const configs = indexByIds(storeRecords("ssh_configs"));
  const identities = indexByIds(storeRecords("ssh_identities"));
  const sshKeys = indexByIds(storeRecords("keys"));
  const groups = indexByIds(storeRecords("groups"));

  const hosts = [];
  for (const record of storeRecords("hosts")) {
    const host = record?.value;
    if (!host || typeof host !== "object" || !host.address) continue;

    const sshConfig = resolveRef(host.ssh_config, configs) || host.ssh_config || {};
    const group = resolveRef(host.group, groups) || host.group;
    hosts.push({ ...host, ssh_config: sshConfig, group });
  }

  return { hosts, identities, sshKeys };
}

function resolveRef(ref, map) {
  if (!ref || typeof ref !== "object") return null;
  for (const id of entityIds(ref)) {
    if (map.has(id)) return map.get(id);
  }
  return null;
}

export function buildExportFiles({ decrypted, outDir, includeSecrets }) {
  const entities = collectEntities(decrypted);
  const keyDir = path.join(outDir, "keys");
  const keyFiles = new Map();
  const aliases = new Set();
  const hosts = [];

  if (includeSecrets) ensurePrivateDir(keyDir);

  for (const rawHost of entities.hosts) {
    const sshConfig = rawHost.ssh_config || rawHost.sshConfig || {};
    const identity = resolveIdentity(sshConfig.identity || rawHost.identity, entities.identities);
    const sshKey = resolveSshKey(identity?.ssh_key || identity?.sshKey, entities.sshKeys);
    const label = stringOrEmpty(rawHost.label);
    const address = stringOrEmpty(rawHost.address);
    const alias = uniqueAlias(label || address || rawHost.local_id || rawHost.id || "termius-host", aliases);
    const privateKey = stringOrEmpty(sshKey?.private_key || sshKey?.privateKey);
    const keyLabel = stringOrEmpty(sshKey?.label) || alias;

    let identityFile = "";
    if (includeSecrets && privateKey) {
      identityFile = writeKeyFile({ keyDir, keyFiles, keyLabel, privateKey });
    }

    hosts.push({
      alias,
      label,
      address,
      port: normalizePort(sshConfig.port),
      username: stringOrEmpty(identity?.username),
      password: includeSecrets ? stringOrEmpty(identity?.password) : "",
      identityFile,
      group: groupLabel(rawHost.group),
      local_id: rawHost.local_id || "",
      id: rawHost.id || "",
    });
  }

  hosts.sort(compareHosts);

  const hostsJson = `${JSON.stringify({ generatedAt: new Date().toISOString(), includeSecrets, hosts }, null, 2)}\n`;
  const sshConfig = buildSshConfig(hosts);
  const credentialsJson = `${JSON.stringify(hosts, null, 2)}\n`;
  const credentialsCsv = buildCsv(hosts);

  writePrivateFile(path.join(outDir, "hosts.json"), hostsJson);
  writePrivateFile(path.join(outDir, "sshconfig"), sshConfig);
  writePrivateFile(path.join(outDir, "credentials.json"), credentialsJson);
  writePrivateFile(path.join(outDir, "credentials.csv"), credentialsCsv);

  const hostCount = hosts.length;
  const passwordCount = hosts.filter((host) => host.password).length;
  const keyCount = hosts.filter((host) => host.identityFile).length;

  return {
    hostCount,
    passwordCount,
    keyCount,
    files: {
      hostsJson: path.join(outDir, "hosts.json"),
      sshConfig: path.join(outDir, "sshconfig"),
      credentialsJson: path.join(outDir, "credentials.json"),
      credentialsCsv: path.join(outDir, "credentials.csv"),
      keysDir: includeSecrets ? keyDir : null,
    },
  };
}

function walk(value, visit) {
  if (!value || typeof value !== "object") return;
  if (!visit(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  for (const item of Object.values(value)) walk(item, visit);
}

function entityIds(value) {
  return [value.local_id, value.id, value.ssh_key_id, value.identity_id].filter(Boolean).map(String);
}

function resolveIdentity(value, identities) {
  if (!value) return null;
  if (typeof value === "object" && (value.username || value.password || value.ssh_key || value.sshKey)) {
    return value;
  }
  const ids = typeof value === "object" ? entityIds(value) : [String(value)];
  for (const id of ids) {
    if (identities.has(id)) return identities.get(id);
  }
  return typeof value === "object" ? value : null;
}

function resolveSshKey(value, sshKeys) {
  if (!value) return null;
  if (typeof value === "object" && (value.private_key || value.privateKey)) return value;
  const ids = typeof value === "object" ? entityIds(value) : [String(value)];
  for (const id of ids) {
    if (sshKeys.has(id)) return sshKeys.get(id);
  }
  return typeof value === "object" ? value : null;
}

function normalizePort(value) {
  if (value == null || value === "") return 22;
  const port = Number(value);
  return Number.isInteger(port) && port > 0 ? port : value;
}

function groupLabel(group) {
  if (!group || typeof group !== "object") return "";
  return stringOrEmpty(group.label || group.name || group.displayLabel);
}

function stringOrEmpty(value) {
  return typeof value === "string" ? value : "";
}

function uniqueAlias(value, aliases) {
  const base = sanitizeHostAlias(value);
  let alias = base;
  let index = 2;
  while (aliases.has(alias)) {
    alias = `${base}-${index}`;
    index += 1;
  }
  aliases.add(alias);
  return alias;
}

function sanitizeHostAlias(value) {
  const alias = String(value)
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9_.@:-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return alias || "termius-host";
}

function sanitizeFileName(value) {
  return sanitizeHostAlias(value).replace(/[:]/g, "-");
}

function writeKeyFile({ keyDir, keyFiles, keyLabel, privateKey }) {
  if (keyFiles.has(privateKey)) return keyFiles.get(privateKey);

  let file = path.join(keyDir, sanitizeFileName(keyLabel));
  let index = 2;
  while (fs.existsSync(file) && fs.readFileSync(file, "utf8") !== privateKey) {
    file = path.join(keyDir, `${sanitizeFileName(keyLabel)}-${index}`);
    index += 1;
  }

  writePrivateFile(file, privateKey.endsWith("\n") ? privateKey : `${privateKey}\n`);
  keyFiles.set(privateKey, file);
  return file;
}

function compareHosts(a, b) {
  return category(a).localeCompare(category(b)) || ipNumber(a.address) - ipNumber(b.address) || a.alias.localeCompare(b.alias);
}

function category(host) {
  if (host.address.startsWith("10.")) return "10";
  if (host.address.startsWith("172.")) return "172";
  if (host.address.startsWith("192.168.")) return "192";
  if (host.identityFile) return "key";
  return "public";
}

function ipNumber(value) {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(value)) return Number.MAX_SAFE_INTEGER;
  return value
    .split(".")
    .map(Number)
    .reduce((acc, part) => acc * 256 + part, 0);
}

function buildSshConfig(hosts) {
  const lines = [
    "# Generated by termius-local-export.",
    "# Review before merging into ~/.ssh/config.",
    "",
  ];

  for (const host of hosts) {
    const alias = sshConfigBareValue("Host", host.alias);
    lines.push(`Host ${alias}`);
    lines.push(`  HostName ${sshConfigBareValue("HostName", host.address)}`);
    if (host.username) lines.push(`  User ${sshConfigBareValue("User", host.username)}`);
    if (host.port) lines.push(`  Port ${sshConfigPort(host.port, alias)}`);
    if (host.identityFile) lines.push(`  IdentityFile ${sshConfigPathValue("IdentityFile", host.identityFile)}`);
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function sshConfigBareValue(field, value) {
  const text = sshConfigSingleLine(field, value);
  if (/\s/.test(text)) {
    throw new Error(`cannot write sshconfig: ${field} contains whitespace`);
  }
  return text;
}

function sshConfigPathValue(field, value) {
  const text = sshConfigSingleLine(field, value);
  if (!/\s|["\\]/.test(text)) return text;
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function sshConfigSingleLine(field, value) {
  const text = String(value ?? "");
  if (!text) {
    throw new Error(`cannot write sshconfig: ${field} is empty`);
  }
  if (/[\r\n]/.test(text)) {
    throw new Error(`cannot write sshconfig: ${field} contains a newline`);
  }
  return text;
}

function sshConfigPort(value, alias) {
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`cannot write sshconfig: Port for host ${alias} must be an integer from 1 to 65535`);
  }
  return String(port);
}

function buildCsv(hosts) {
  const columns = ["Alias", "Label", "Host", "Port", "Username", "Password", "PrivateKeyPath", "Group"];
  const rows = hosts.map((host) => [
    host.alias,
    host.label,
    host.address,
    host.port,
    host.username,
    host.password,
    host.identityFile,
    host.group,
  ]);
  return `${[columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
