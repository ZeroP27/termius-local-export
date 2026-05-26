import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const CONNECT_TIMEOUT_MS = 10000;
const EVALUATE_TIMEOUT_MS = 70000;
const OPEN_SOCKET_STATE = 1;

export async function exportIndexedDB({ termius, port, outFile, launch, dbNames }) {
  const baseUrl = `http://127.0.0.1:${port}`;
  let launchedProcess = null;

  if (!(await canReachDevTools(baseUrl))) {
    if (!launch) {
      throw new Error(
        `Termius is not reachable at ${baseUrl}. Quit Termius and rerun with --launch, or start it manually with --remote-debugging-port=${port}.`,
      );
    }
    launchedProcess = launchTermius(termius.executable, port);
    await waitForDevTools(baseUrl, 30000);
  }

  const target = await findTermiusTarget(baseUrl, termius);
  const client = await CdpClient.connect(target.webSocketDebuggerUrl);
  try {
    const json = await evaluateIndexedDBExport(client, dbNames);
    fs.writeFileSync(outFile, `${json}\n`, { mode: 0o600 });
    fs.chmodSync(outFile, 0o600);
    return {
      path: outFile,
      targetUrl: target.url,
      launched: Boolean(launchedProcess),
    };
  } finally {
    client.close();
    if (launchedProcess) {
      launchedProcess.kill();
    }
  }
}

async function canReachDevTools(baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/json/version`);
    return response.ok;
  } catch {
    return false;
  }
}

function launchTermius(executable, port) {
  const child = spawn(executable, [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return child;
}

async function waitForDevTools(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canReachDevTools(baseUrl)) return;
    await delay(500);
  }
  throw new Error(`Timed out waiting for Termius DevTools endpoint at ${baseUrl}`);
}

async function findTermiusTarget(baseUrl, termius) {
  const response = await fetch(`${baseUrl}/json/list`);
  if (!response.ok) {
    throw new Error(`Cannot list DevTools targets: HTTP ${response.status}`);
  }
  const targets = await response.json();
  const preferred = selectTermiusTarget(targets, termius);

  if (!preferred) {
    throw new Error(
      `No debuggable Termius page target found at ${baseUrl}. The port may belong to another app or Termius may not have opened its UI target yet.`,
    );
  }
  return preferred;
}

export function selectTermiusTarget(targets, termius) {
  const pages = targets.filter((target) => target.type === "page" && target.webSocketDebuggerUrl);
  return pages.find((target) => isTermiusTarget(target, termius)) || null;
}

function isTermiusTarget(target, termius) {
  if (!target.url?.startsWith("file://")) return false;

  const targetPath = filePathFromUrl(target.url);
  const appPath = termius?.appPath ? path.resolve(termius.appPath) : null;
  const inTermiusApp = appPath && targetPath ? isPathInside(path.resolve(targetPath), appPath) : false;
  const isUiProcess = targetPath?.split(path.sep).includes("ui-process") || target.url.includes("ui-process");

  return inTermiusApp && isUiProcess;
}

function filePathFromUrl(value) {
  try {
    return fileURLToPath(value);
  } catch {
    return null;
  }
}

function isPathInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

async function evaluateIndexedDBExport(client, dbNames) {
  const expression = `(${browserIndexedDBExport.toString()})(${JSON.stringify(dbNames)})`;
  const response = await client.call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    timeout: 60000,
  }, EVALUATE_TIMEOUT_MS);

  if (response.exceptionDetails) {
    const message =
      response.exceptionDetails.exception?.description ||
      response.exceptionDetails.text ||
      "Runtime.evaluate failed";
    throw new Error(message);
  }

  if (response.result.type !== "string") {
    throw new Error("IndexedDB export did not return JSON text");
  }
  return response.result.value;
}

async function browserIndexedDBExport(dbNames) {
  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function openDatabase(name) {
    return requestToPromise(indexedDB.open(name));
  }

  const available = indexedDB.databases ? await indexedDB.databases() : [];
  const names =
    dbNames && dbNames.length > 0
      ? dbNames.map((name) => ({ name }))
      : available.filter((item) => item && item.name);

  const databases = [];
  for (const info of names) {
    const db = await openDatabase(info.name);
    const stores = {};

    for (const storeName of Array.from(db.objectStoreNames)) {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const keys = await requestToPromise(store.getAllKeys());
      const values = await requestToPromise(store.getAll());
      stores[storeName] = values.map((value, index) => ({
        key: keys[index],
        value,
      }));
    }

    databases.push({
      name: db.name,
      version: db.version,
      stores,
    });
    db.close();
  }

  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    href: location.href,
    userAgent: navigator.userAgent,
    databases,
  });
}

class CdpClient {
  static connect(url, timeoutMs = CONNECT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket !== "function") {
        reject(new Error("Global WebSocket is unavailable; use Node.js 22 or newer"));
        return;
      }

      const socket = new WebSocket(url);
      let settled = false;
      const timer = setTimeout(() => {
        settleReject(new Error(`Timed out connecting to CDP websocket after ${timeoutMs}ms: ${url}`));
        try {
          socket.close();
        } catch {
          // Nothing useful to do if the socket cannot be closed during setup.
        }
      }, timeoutMs);

      function settleResolve(client) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(client);
      }

      function settleReject(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }

      socket.addEventListener("open", () => settleResolve(new CdpClient(socket)), { once: true });
      socket.addEventListener(
        "error",
        () => settleReject(new Error(`Cannot connect to CDP websocket: ${url}`)),
        { once: true },
      );
    });
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    socket.addEventListener("message", (event) => this.onMessage(event.data));
    socket.addEventListener("close", () => this.failAll(new Error("CDP connection closed")));
    socket.addEventListener("error", () => this.failAll(new Error("CDP connection error")));
  }

  call(method, params = {}, timeoutMs = 30000) {
    if (this.closed || this.socket.readyState !== OPEN_SOCKET_STATE) {
      return Promise.reject(new Error("CDP connection is not open"));
    }

    const id = this.nextId;
    this.nextId += 1;

    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });

      try {
        this.socket.send(payload);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  onMessage(data) {
    const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
    const message = JSON.parse(text);
    if (!message.id || !this.pending.has(message.id)) return;

    const pending = this.pending.get(message.id);
    this.pending.delete(message.id);

    if (message.error) {
      pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
    } else {
      pending.resolve(message.result);
    }
  }

  close() {
    this.failAll(new Error("CDP connection closed"));
    try {
      this.socket.close();
    } catch {
      // Closing is best-effort; pending calls have already been rejected.
    }
  }

  failAll(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }
}
