import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";

function flow() {
  const ctx = vm.createContext({ URLSearchParams, Uint8Array, btoa });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../public/autoitem/flow.js"), "utf8"), ctx);
  return ctx.autoItemFlow;
}

function fixture({ shops = [7], rows = [[11, 12], [13]], exported = 3 } = {}) {
  const commands = [];
  let reads = 0;
  let posted = 0;
  const backup = [];
  const api = {
    async currentShop() { return { id: shops[Math.min(reads++, shops.length - 1)], name: "shana1" }; },
    async pending(page) {
      return { total: 3, items: rows[page - 1].map(id => ({ id, status: "READY_TO_PUBLISH" })) };
    },
    async export(ids) {
      posted++;
      assert.equal([...ids].join(","), "11,12,13");
      return { data: new Blob(["abc"]), exported, selected: 3, skipped: 0 };
    },
  };
  const native = async message => {
    commands.push(message);
    return { type: { begin: "ready", chunk: "received", finish: "started" }[message.type] };
  };
  return { api, native, commands, backup, posted: () => posted };
}

test("one click collects all pages and hands the Excel to the active shop", async () => {
  const f = fixture();
  await flow().run(f.api, f.native, () => {}, file => f.backup.push(file));
  assert.equal(f.commands[0].shopId, 7);
  assert.equal(f.commands[1].data, "YWJj");
  assert.equal(f.commands[2].type, "finish");
  assert.equal(f.posted(), 1);
  assert.equal(f.backup.length, 0);
});

test("switching shops during collection prevents the export", async () => {
  const f = fixture({ shops: [7, 4] });
  await assert.rejects(flow().run(f.api, f.native, () => {}, () => {}), /切换/);
  assert.equal(f.posted(), 0);
});

test("a short export is preserved for inspection without starting AutoItem", async () => {
  const f = fixture({ exported: 2 });
  await assert.rejects(flow().run(f.api, f.native, () => {}, file => f.backup.push(file)), /数量/);
  assert.equal(f.backup[0].size, 3);
  assert.equal(f.commands.some(command => command.type === "finish"), false);
});
