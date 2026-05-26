import test from "node:test";
import assert from "node:assert/strict";
import { selectTermiusTarget } from "../lib/cdp.js";

const termius = {
  appPath: "/Applications/Termius.app",
};

test("selects the Termius ui-process DevTools target", () => {
  const target = selectTermiusTarget([
    {
      type: "page",
      url: "https://example.com",
      webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/other",
    },
    {
      type: "page",
      url: "file:///Applications/Termius.app/Contents/Resources/app.asar/ui-process/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/termius",
    },
  ], termius);

  assert.equal(target.webSocketDebuggerUrl, "ws://127.0.0.1/devtools/page/termius");
});

test("does not select another app's ui-process target", () => {
  const target = selectTermiusTarget([
    {
      type: "page",
      title: "Other",
      url: "file:///Applications/Other.app/Contents/Resources/app.asar/ui-process/index.html",
      webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/other",
    },
  ], termius);

  assert.equal(target, null);
});

test("does not fall back to an unrelated debuggable page", () => {
  const target = selectTermiusTarget([
    {
      type: "page",
      title: "Chrome",
      url: "https://example.com",
      webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/other",
    },
  ], termius);

  assert.equal(target, null);
});
