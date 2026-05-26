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
