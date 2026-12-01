import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.join(__dirname, "../../public");
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ shopId = 7, responses = {} } = {}) {
  const requests = [];
  const timers = new Map();
  let timerId = 0;
  let closeCount = 0;
  const scope = vm.createContext({
    document: {
      createElement: () => ({
        toggleAttribute() {},
        addEventListener(name, listener) { this[name] = listener; },
      }),
    },
    setTimeout(action) { timers.set(++timerId, action); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(fs.readFileSync(path.join(root, "autoitem/image-audit.js"), "utf8"), scope);
  const controls = scope.createImageAuditControls({
    currentShop: async () => ({ id: shopId }),
    connect: () => ({
      async send(request) {
        requests.push({ ...request });
        const result = responses[request.type]?.shift();
        if (result instanceof Error) throw result;
        return result ?? {
          type: "audit-status", state: "idle", total: 0, processed: 0, review: 0,
        };
      },
      close() { closeCount++; },
    }),
  });
  return { controls, requests, timers, closed: () => closeCount };
}

test("image audit is loaded after the AutoItem flow and before the management page controller", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const entry = manifest.content_scripts.find(script => script.js.includes("autoitem/page.js"));
  assert.deepEqual(entry.matches, ["https://39.107.244.239/*"]);
  assert.deepEqual(entry.js, ["autoitem/flow.js", "autoitem/image-audit.js", "autoitem/page.js"]);
});

test("mount only reads status and only a trusted click starts an audit", async () => {
  const { controls, requests, closed } = fixture();
  controls.sync("shana1");
  await settle();
  assert.deepEqual(requests, [{ type: "audit-status", shopId: 7 }]);
  await controls.button.click({ isTrusted: false });
  assert.equal(requests.length, 1);
  await controls.button.click({ isTrusted: true });
  assert.deepEqual(requests[1], { type: "audit-start", shopId: 7 });
  assert.equal(closed(), 2);
});

test("62\u5e97 enables the button and starts its own audit", async () => {
  const { controls, requests } = fixture({ shopId: 4 });
  controls.sync("62\u5e97");
  await settle();
  assert.equal(controls.button.disabled, false);
  await controls.button.click({ isTrusted: true });
  assert.deepEqual(requests, [
    { type: "audit-status", shopId: 4 },
    { type: "audit-start", shopId: 4 },
  ]);
});

test("checks the actual management shop ID before contacting the connector", async () => {
  const { controls, requests } = fixture({ shopId: 4 });
  controls.sync("shana1");
  await settle();
  await controls.button.click({ isTrusted: true });
  assert.deepEqual(requests, []);
  assert.match(controls.status.textContent, /店铺/);
});

test("tracks the running queue and shows the report after it finishes", async () => {
  const { controls, requests, timers } = fixture({ responses: {
    "audit-status": [
      { type: "audit-status", state: "running", total: 13, processed: 5, review: 1 },
      { type: "audit-status", state: "done", total: 13, processed: 13, review: 2, report: "C:/Downloads/index.html" },
    ],
  } });
  controls.sync("shana1");
  await settle();
  assert.equal(controls.button.disabled, true);
  assert.match(controls.status.textContent, /5\s*\/\s*13/);
  const [key, timer] = [...timers.entries()][0];
  timers.delete(key);
  await timer();
  assert.equal(controls.button.disabled, false);
  assert.match(controls.status.textContent, /13\s*\/\s*13/);
  assert.match(controls.status.textContent, /报告/);
  assert.equal(controls.status.title, "C:/Downloads/index.html");
  assert.deepEqual(requests.map(request => request.type), ["audit-status", "audit-status"]);
});


test("switching away from shana1 clears its progress and stops polling", async () => {
  const { controls, requests, timers } = fixture({ responses: {
    "audit-status": [
      { type: "audit-status", state: "running", total: 13, processed: 5, review: 1 },
    ],
  } });
  controls.sync("shana1");
  await settle();
  assert.equal(timers.size, 1);
  controls.sync("unknown shop");
  assert.equal(timers.size, 0);
  assert.equal(controls.button.disabled, true);
  assert.match(controls.status.textContent, /未配置/);
  await controls.button.click({ isTrusted: true });
  assert.equal(requests.length, 1);
});


test("a temporary connection failure keeps a known running audit under observation", async () => {
  const { controls, timers } = fixture({ responses: {
    "audit-status": [
      { type: "audit-status", state: "running", total: 13, processed: 5, review: 0 },
      new Error("连接暂时中断"),
      { type: "audit-status", state: "done", total: 13, processed: 13, review: 0 },
    ],
  } });
  async function poll() {
    const [key, timer] = [...timers.entries()][0];
    timers.delete(key);
    await timer();
  }
  controls.sync("shana1");
  await settle();
  await poll();
  assert.equal(controls.button.disabled, true);
  assert.match(controls.status.textContent, /重试/);
  await poll();
  assert.equal(controls.button.disabled, false);
  assert.match(controls.status.textContent, /审核完成/);
});
