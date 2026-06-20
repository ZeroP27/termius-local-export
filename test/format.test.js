import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { buildExportFiles, collectEntities } from "../lib/format.js";

test("collects host, identity, and key entities from nested IndexedDB export", () => {
  const root = {
    databases: [
      {
        stores: {
          entities: [
            {
              value: {
                entityName: "host",
                local_id: "h1",
                address: "203.0.113.10",
                label: "prod one",
                ssh_config: {
                  port: 2222,
                  identity: {
                    entityName: "identity",
                    username: "root",
                    password: "secret",
                    ssh_key: {
                      entityName: "sshKey",
                      label: "prod-key",
                      private_key: "dummy-private-key",
                    },
                  },
                },
              },
            },
          ],
        },
      },
    ],
  };

  const entities = collectEntities(root);
  assert.equal(entities.hosts.length, 1);
});

test("collects entities from the store-based layout linked by id/local_id", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "termius-format-test-"));
  const decrypted = {
    databases: [
      {
        name: "hosts",
        stores: {
          hosts: [
            {
              value: {
                local_id: 32,
                id: 24765063,
                address: "203.0.113.10",
                label: "prod one",
                group: { id: 2083970, local_id: 5 },
                ssh_config: { id: 25419430, local_id: 32 },
              },
            },
            // Key-auth host with a blank password (decrypts to "").
            {
              value: {
                local_id: 33,
                id: 24765064,
                address: "203.0.113.11",
                label: "key only",
                group: null,
                ssh_config: { id: 25419431, local_id: 33 },
              },
            },
          ],
        },
      },
      {
        name: "ssh_configs",
        stores: {
          ssh_configs: [
            { value: { local_id: 32, id: 25419430, port: 2222, identity: { id: 16245555, local_id: 20 } } },
            { value: { local_id: 33, id: 25419431, port: null, identity: { id: 16245556, local_id: 21 } } },
          ],
        },
      },
      {
        name: "ssh_identities",
        stores: {
          ssh_identities: [
            { value: { local_id: 20, id: 16245555, username: "root", password: "secret", ssh_key: { id: 1962263, local_id: 8 } } },
            { value: { local_id: 21, id: 16245556, username: "deploy", password: "" } },
          ],
        },
      },
      {
        name: "keys",
        stores: {
          keys: [{ value: { local_id: 8, id: 1962263, label: "prod-key", private_key: "dummy-private-key" } }],
        },
      },
      {
        name: "groups",
        stores: {
          groups: [{ value: { local_id: 5, id: 2083970, label: "production" } }],
        },
      },
    ],
  };

  const entities = collectEntities(decrypted);
  assert.equal(entities.hosts.length, 2);

  const summary = buildExportFiles({ decrypted, outDir, includeSecrets: true });
  assert.equal(summary.hostCount, 2);
  assert.equal(summary.passwordCount, 1);
  assert.equal(summary.keyCount, 1);

  const config = fs.readFileSync(path.join(outDir, "sshconfig"), "utf8");
  assert.match(config, /Host prod-one/);
  assert.match(config, /HostName 203\.0\.113\.10/);
  assert.match(config, /Port 2222/);
  assert.match(config, /User root/);
  assert.match(config, /Host key-only/);

  const csv = fs.readFileSync(path.join(outDir, "credentials.csv"), "utf8");
  assert.match(csv, /secret/);
  assert.match(csv, /production/);

  fs.rmSync(outDir, { recursive: true, force: true });
});

test("writes portable export files and sanitizes host aliases", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "termius-format-test-"));
  const decrypted = {
    databases: [
      {
        stores: {
          entities: [
            {
              value: {
                entityName: "host",
                address: "203.0.113.10",
                label: "prod one",
                group: { label: "production" },
                ssh_config: {
                  port: 2222,
                  identity: {
                    entityName: "identity",
                    username: "root",
                    password: "secret",
                  },
                },
              },
            },
          ],
        },
      },
    ],
  };

  const summary = buildExportFiles({ decrypted, outDir, includeSecrets: true });
  assert.equal(summary.hostCount, 1);
  assert.equal(summary.passwordCount, 1);
  assert.match(fs.readFileSync(path.join(outDir, "sshconfig"), "utf8"), /Host prod-one/);
  assert.match(fs.readFileSync(path.join(outDir, "credentials.csv"), "utf8"), /secret/);

  fs.rmSync(outDir, { recursive: true, force: true });
});

test("escapes spreadsheet formulas in CSV output", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "termius-format-test-"));
  const decrypted = {
    databases: [
      {
        stores: {
          entities: [
            {
              value: {
                entityName: "host",
                address: "+example.com",
                label: "=prod",
                group: { label: "@production" },
                ssh_config: {
                  identity: {
                    entityName: "identity",
                    username: "@root",
                    password: "-secret",
                  },
                },
              },
            },
          ],
        },
      },
    ],
  };

  buildExportFiles({ decrypted, outDir, includeSecrets: true });
  const csv = fs.readFileSync(path.join(outDir, "credentials.csv"), "utf8");
  assert.match(csv, /'=prod/);
  assert.match(csv, /'\+example\.com/);
  assert.match(csv, /'@root/);
  assert.match(csv, /'-secret/);
  assert.match(csv, /'@production/);

  fs.rmSync(outDir, { recursive: true, force: true });
});

test("rejects newline injection in ssh config values", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "termius-format-test-"));
  const decrypted = {
    databases: [
      {
        stores: {
          entities: [
            {
              value: {
                entityName: "host",
                address: "203.0.113.10\nProxyCommand bad",
                label: "prod",
                ssh_config: {
                  identity: {
                    entityName: "identity",
                    username: "root",
                  },
                },
              },
            },
          ],
        },
      },
    ],
  };

  assert.throws(
    () => buildExportFiles({ decrypted, outDir, includeSecrets: false }),
    /HostName contains a newline/,
  );

  fs.rmSync(outDir, { recursive: true, force: true });
});
