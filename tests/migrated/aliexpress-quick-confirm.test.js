"use strict";

// 确认属性核心逻辑的单元测试：只用 Node 内置能力，DOM 全部用本文件的假对象拼装，
// 这样无需引入 jsdom 等第三方依赖，也能验证浏览器侧的筛选与定位规则。
import { test } from "vitest";
import assert from "node:assert/strict";

import "../../public/aliexpress-quick-confirm-core.js";
import "../../public/aliexpress-quick-confirm.js";

const core = globalThis.QsdAliExpressQuickConfirm;

const DEFAULT_RECT = { left: 100, top: 400, width: 120, height: 40 };

function makeComputedStyle(overrides) {
  return Object.assign(
    { display: "inline-block", visibility: "visible", opacity: "1", pointerEvents: "auto" },
    overrides || {}
  );
}

// 假按钮：只实现核心逻辑实际会碰到的成员（textContent、tagName、矩形、属性、父级）
function makeButton(options) {
  const config = options || {};
  const element = {
    tagName: config.tagName === undefined ? "BUTTON" : config.tagName,
    textContent: config.text === undefined ? "去设置" : config.text,
    disabled: Boolean(config.disabled),
    parentElement: config.parent || null,
    computedStyle: makeComputedStyle(config.style),
    attributes: {},
    getBoundingClientRect() {
      const rect = config.rect === undefined ? DEFAULT_RECT : config.rect;
      return Object.assign({}, rect);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(element.attributes, name)
        ? element.attributes[name]
        : null;
    },
    setAttribute(name, value) {
      element.attributes[name] = String(value);
    }
  };
  if (config.ariaDisabled) element.setAttribute("aria-disabled", "true");
  if (config.parent) config.parent.children.push(element);
  return element;
}

// 假容器：textContent 由自身文案加上子节点文字拼出，用来模拟真实祖先的聚合文本
function makeContainer(options) {
  const config = options || {};
  const container = {
    tagName: config.tagName === undefined ? "DIV" : config.tagName,
    children: [],
    parentElement: config.parent || null,
    label: config.label || ""
  };
  Object.defineProperty(container, "textContent", {
    get() {
      return (
        container.label +
        container.children.map((child) => child.textContent || "").join("")
      );
    }
  });
  (config.children || []).forEach((child) => {
    child.parentElement = container;
    container.children.push(child);
  });
  return container;
}

function makeRoot(buttons) {
  return {
    querySelectorAll(selector) {
      return selector === "button" ? buttons : [];
    }
  };
}

function makeView(options) {
  const config = options || {};
  return {
    innerWidth: config.innerWidth === undefined ? 1440 : config.innerWidth,
    innerHeight: 900,
    getComputedStyle(element) {
      if (typeof config.styles === "function") return config.styles(element);
      return element && element.computedStyle ? element.computedStyle : makeComputedStyle();
    }
  };
}

// ---------------------------------------------------------------- 文字规范化

test("normalizeText 返回嵌套结构里的文本并去掉全部空白", () => {
  const nested = makeContainer({
    label: " 去 ",
    children: [{ textContent: "设\n定" }]
  });

  assert.equal(core.normalizeText(nested), "去设定");
});

test("normalizeText 去掉全角空格与不换行空格", () => {
  const button = makeButton({ text: "\u3000去\u00a0设置 \n\t" });

  assert.equal(core.normalizeText(button), "去设置");
});

test("normalizeText 对 null 和缺失 textContent 返回空串", () => {
  assert.equal(core.normalizeText(null), "");
  assert.equal(core.normalizeText({}), "");
  assert.equal(core.normalizeText({ textContent: 42 }), "");
});

test("normalizeText 不做截断，「去设置说明」保持原样", () => {
  assert.equal(core.normalizeText(makeButton({ text: "去设置说明" })), "去设置说明");
});

// -------------------------------------------------------------- 可见性过滤

test("isVisibleButton 对正常可见的按钮返回 true", () => {
  assert.equal(core.isVisibleButton(makeButton(), makeView()), true);
});

test("isVisibleButton 对非 BUTTON 元素返回 false", () => {
  assert.equal(core.isVisibleButton(makeButton({ tagName: "A" }), makeView()), false);
  assert.equal(core.isVisibleButton(null, makeView()), false);
});

test("isVisibleButton 对 display:none、visibility、opacity:0、pointer-events 返回 false", () => {
  const view = makeView();
  assert.equal(core.isVisibleButton(makeButton({ style: { display: "none" } }), view), false);
  assert.equal(core.isVisibleButton(makeButton({ style: { visibility: "hidden" } }), view), false);
  assert.equal(core.isVisibleButton(makeButton({ style: { visibility: "collapse" } }), view), false);
  assert.equal(core.isVisibleButton(makeButton({ style: { opacity: "0" } }), view), false);
  assert.equal(core.isVisibleButton(makeButton({ style: { pointerEvents: "none" } }), view), false);
});

test("isVisibleButton 对零尺寸、禁用、aria-disabled 返回 false", () => {
  const view = makeView();
  const zeroWidth = makeButton({ rect: { left: 10, top: 10, width: 0, height: 40 } });
  const zeroHeight = makeButton({ rect: { left: 10, top: 10, width: 120, height: 0 } });

  assert.equal(core.isVisibleButton(zeroWidth, view), false);
  assert.equal(core.isVisibleButton(zeroHeight, view), false);
  assert.equal(core.isVisibleButton(makeButton({ disabled: true }), view), false);
  assert.equal(core.isVisibleButton(makeButton({ ariaDisabled: true }), view), false);
});

test("isVisibleButton 在缺少 API 时不抛异常", () => {
  const bare = { tagName: "BUTTON", textContent: "去设置" };

  assert.equal(core.isVisibleButton(bare, undefined), true);
  assert.equal(core.isVisibleButton(makeButton(), {}), true);
});

// ---------------------------------------------------------- 「去设置」候选筛选

test("findGoToSettingsButton 唯一匹配时返回该按钮且没有错误", () => {
  const button = makeButton({ text: " 去设置 " });
  const result = core.findGoToSettingsButton(makeRoot([button]), makeView());

  assert.equal(result.button, button);
  assert.equal(result.error, null);
});

test("findGoToSettingsButton 无候选时返回未找到去设置的错误", () => {
  const result = core.findGoToSettingsButton(makeRoot([makeButton({ text: "确认" })]), makeView());

  assert.equal(result.button, null);
  assert.match(result.error, /未找到/);
  assert.match(result.error, /去设置/);
});

test("findGoToSettingsButton 跳过隐藏与禁用候选", () => {
  const visible = makeButton({ text: "去设置" });
  const hidden = makeButton({ text: "去设置", style: { display: "none" } });
  const disabled = makeButton({ text: "去设置", disabled: true });
  const result = core.findGoToSettingsButton(makeRoot([hidden, disabled, visible]), makeView());

  assert.equal(result.button, visible);
  assert.equal(result.error, null);
});

test("findGoToSettingsButton 不匹配「去设置说明」这类近似文案", () => {
  const result = core.findGoToSettingsButton(makeRoot([makeButton({ text: "去设置说明" })]), makeView());

  assert.equal(result.button, null);
  assert.match(result.error, /未找到/);
});

test("findGoToSettingsButton 多候选时选择唯一带「海关监管属性」祖先的按钮", () => {
  const plain = makeContainer({ label: "其他属性组", children: [makeButton({ text: "去设置" })] });
  const customs = makeContainer({ label: "海关监管属性", children: [makeButton({ text: "去设置" })] });
  const root = makeRoot([plain.children[0], customs.children[0]]);

  const result = core.findGoToSettingsButton(root, makeView());

  assert.equal(result.button, customs.children[0]);
  assert.equal(result.error, null);
});

test("findGoToSettingsButton 多候选且都有「海关监管属性」祖先时返回 null 和错误", () => {
  const firstGroup = makeContainer({ label: "海关监管属性", children: [makeButton({ text: "去设置" })] });
  const secondGroup = makeContainer({ label: "海关监管属性", children: [makeButton({ text: "去设置" })] });
  const root = makeRoot([firstGroup.children[0], secondGroup.children[0]]);

  const result = core.findGoToSettingsButton(root, makeView());

  assert.equal(result.button, null);
  assert.match(result.error, /不唯一|多个/);
  assert.match(result.error, /人工/);
});

test("findGoToSettingsButton 祖先链自引用时仍能在有限步内给出结论", () => {
  // 两个候选：一个挂在自引用且无关键词的容器下，一个挂在正常的关键词容器下。
  // 前者必须被判定为「无上下文祖先」而不是死循环，最终选中后者。
  const loopingButton = makeButton({ text: "去设置" });
  const loop = makeContainer({ label: "其他区域", children: [loopingButton] });
  loop.parentElement = loop;

  const customsButton = makeButton({ text: "去设置" });
  makeContainer({ label: "海关监管属性", children: [customsButton] });

  const result = core.findGoToSettingsButton(makeRoot([loopingButton, customsButton]), makeView());

  assert.equal(result.button, customsButton);
  assert.equal(result.error, null);
});

// ------------------------------------------------------ 侧边栏「确认」候选筛选

function rightSideRect(left) {
  return { left, top: 500, width: 88, height: 32 };
}

test("findNewDrawerConfirmButton 忽略 baseline 中已存在的确认按钮", () => {
  const baselineConfirm = makeButton({ text: "确认", rect: rightSideRect(900) });
  const freshConfirm = makeButton({ text: "确认", rect: rightSideRect(960) });
  const view = makeView({ innerWidth: 1440 });
  const root = makeRoot([baselineConfirm, freshConfirm]);

  const result = core.findNewDrawerConfirmButton(root, view, new Set([baselineConfirm]));

  assert.equal(result.button, freshConfirm);
  assert.equal(result.error, null);
});

test("findNewDrawerConfirmButton 忽略位于视口左侧的确认按钮", () => {
  const leftConfirm = makeButton({ text: "确认", rect: rightSideRect(200) });
  const rightConfirm = makeButton({ text: "确认", rect: rightSideRect(900) });
  const view = makeView({ innerWidth: 1440 });

  const result = core.findNewDrawerConfirmButton(makeRoot([leftConfirm, rightConfirm]), view, null);

  assert.equal(result.button, rightConfirm);
  assert.equal(result.error, null);
});

test("findNewDrawerConfirmButton 接受数组形式的 baseline", () => {
  const baselineConfirm = makeButton({ text: "确认", rect: rightSideRect(900) });
  const freshConfirm = makeButton({ text: "确认", rect: rightSideRect(1000) });
  const view = makeView({ innerWidth: 1440 });

  const result = core.findNewDrawerConfirmButton(makeRoot([baselineConfirm, freshConfirm]), view, [
    baselineConfirm
  ]);

  assert.equal(result.button, freshConfirm);
});

test("findNewDrawerConfirmButton 无候选时错误文案包含「未找到确认按钮」", () => {
  const view = makeView({ innerWidth: 1440 });
  const result = core.findNewDrawerConfirmButton(makeRoot([]), view, []);

  assert.equal(result.button, null);
  assert.ok(result.error.includes("未找到确认按钮"));
});

test("findNewDrawerConfirmButton 两个新右侧候选时返回 null 和错误", () => {
  const first = makeButton({ text: "确认", rect: rightSideRect(900) });
  const second = makeButton({ text: "确认", rect: rightSideRect(1100) });
  const view = makeView({ innerWidth: 1440 });

  const result = core.findNewDrawerConfirmButton(makeRoot([first, second]), view, null);

  assert.equal(result.button, null);
  assert.match(result.error, /无法唯一|多个/);
});

test("findNewDrawerConfirmButton 跳过隐藏与禁用候选", () => {
  const hidden = makeButton({ text: "确认", rect: rightSideRect(900), style: { visibility: "hidden" } });
  const disabled = makeButton({ text: "确认", rect: rightSideRect(950), disabled: true });
  const target = makeButton({ text: "确认", rect: rightSideRect(1000) });
  const view = makeView({ innerWidth: 1440 });

  const result = core.findNewDrawerConfirmButton(makeRoot([hidden, disabled, target]), view, null);

  assert.equal(result.button, target);
  assert.equal(result.error, null);
});

// ------------------------------------------------------------ 悬浮位置计算

test("findSubmitButton 用视口底部可见的「提交」定位，即使按钮暂时禁用", () => {
  const target = makeButton({
    text: " 提　交 ",
    rect: { left: 1100, top: 845, width: 72, height: 36 },
    disabled: true,
    style: { pointerEvents: "none" }
  });
  const root = makeRoot([
    makeButton({ text: "提交" }),
    makeButton({ text: "提交审核", rect: { top: 860, width: 80, height: 36 } }),
    makeButton({ text: "提交", rect: { top: 860, width: 72, height: 36 }, style: { display: "none" } }),
    makeButton({ text: "提交", rect: { top: 950, width: 72, height: 36 } }),
    target
  ]);

  assert.equal(core.findSubmitButton(root, { ...makeView(), innerHeight: 900 }), target);
  assert.equal(core.findSubmitButton(makeRoot([]), makeView()), null);
});

test("calculateFloatingPosition 在左中右档位都对齐参考按钮中心并高于其 12px", () => {
  const viewportHeight = 900;
  const cases = [
    { left: 16, top: 800, width: 72 },
    { left: 640, top: 620, width: 72 },
    { left: 1200, top: 500, width: 72 }
  ];

  cases.forEach((referenceRect) => {
    const position = core.calculateFloatingPosition(referenceRect, viewportHeight);
    assert.equal(position.left, referenceRect.left + referenceRect.width / 2);
    assert.equal(position.bottom, viewportHeight - referenceRect.top + 12);
    assert.equal(viewportHeight - position.bottom, referenceRect.top - 12);
  });
});

test("calculateFloatingPosition 支持自定义 gap 并取整", () => {
  const referenceRect = { left: 100.4, top: 400.6, width: 75.4 };
  const position = core.calculateFloatingPosition(referenceRect, 900, 20);

  assert.equal(position.left, 138);
  assert.equal(position.bottom, 519);
});

test("calculateFloatingPosition 缺省 gap 为 12", () => {
  const position = core.calculateFloatingPosition({ left: 100, top: 400, width: 72 }, 900);

  assert.equal(position.bottom, 512);
});

test("FALLBACK_POSITION 为 24/86 且不可被意外改写", () => {
  assert.deepEqual(core.FALLBACK_POSITION, { left: 24, bottom: 86 });
  assert.equal(Object.isFrozen(core.FALLBACK_POSITION), true);
});

// ---------------------------------------------------------------- 常量导出

test("导出 Task 2 会复用的文案与魔数常量", () => {
  assert.equal(core.GO_TO_SETTINGS_TEXT, "去设置");
  assert.equal(core.CONFIRM_TEXT, "确认");
  assert.equal(core.CONTEXT_KEYWORD, "海关监管属性");
  assert.equal(core.DRAWER_GAP, 12);
  assert.equal(core.DRAWER_TIMEOUT_MS, 10000);
});

test("核心模块同时挂载到 globalThis 上供页面脚本消费", () => {
  assert.equal(globalThis.QsdAliExpressQuickConfirm, core);
});

// ================================================================ Task 2：页面编排
// 页面脚本拆成「纯逻辑 createController」和「浏览器专用 mountFloatingButton」两部分，
// 因此下面只用本文件的假对象就能驱动完整状态机，不需要 jsdom，也不需要真实浏览器。

const page = globalThis.QsdAliExpressQuickConfirmPage;

// 假按钮的 click()：真实 DOM 里 React/Semi 监听原生 click，这里同样只记录并触发回调。
// 回调放在可写的 button.onClick 上，方便用例在创建之后再挂「点击后侧边栏弹出」的行为。
function makeClickableButton(options) {
  const config = options || {};
  const button = makeButton(config);
  button.clickCount = 0;
  button.onClick = typeof config.onClick === "function" ? config.onClick : null;
  button.click = function () {
    button.clickCount += 1;
    if (typeof button.onClick === "function") button.onClick(button);
  };
  return button;
}

// 可变假根节点：支持 querySelectorAll("button")、getElementById，以及运行中增删按钮
function makeMutableRoot(initialButtons) {
  const buttons = (initialButtons || []).slice();
  return {
    querySelectorAll(selector) {
      return selector === "button" ? buttons.slice() : [];
    },
    getElementById() {
      return null;
    },
    add(button) {
      buttons.push(button);
    },
    remove(button) {
      buttons.splice(buttons.indexOf(button), 1);
    }
  };
}

// 假 MutationObserver 工厂：记录创建/observe/disconnect 次数，并提供 trigger() 手动触发回调
function makeObserverFactory() {
  const factory = {
    instances: [],
    created: 0,
    observeCalls: 0,
    disconnectCalls: 0,
    create(callback) {
      factory.created += 1;
      const instance = {
        callback,
        observe() {
          factory.observeCalls += 1;
        },
        disconnect() {
          factory.disconnectCalls += 1;
        },
        trigger() {
          callback([]);
        }
      };
      factory.instances.push(instance);
      return instance;
    },
    last() {
      return factory.instances[factory.instances.length - 1];
    }
  };
  return factory;
}

// 控制器夹具：默认 timeoutMs 30ms、restoreDelayMs 0，用真实定时器保证测试既快又不悬挂
function makeControllerFixture(options) {
  const config = options || {};
  const observers = makeObserverFactory();
  let drawerButton = null;
  const fixtureCore = {
    ...core,
    readCustomsState(rootNode, view) {
      return { ...core.findGoToSettingsButton(rootNode, view), configured: Boolean(drawerButton?.clickCount) };
    },
    readCustomsDrawer(rootNode, view, baseline) {
      const opening = rootNode.querySelectorAll("button").some(button =>
        core.normalizeText(button) === core.GO_TO_SETTINGS_TEXT && button.clickCount);
      if (!opening) return {panel: null, button: null, error: core.ERROR_MESSAGES.confirmNotFound};
      const result = core.findNewDrawerConfirmButton(rootNode, view, baseline, false);
      if (result.button) drawerButton = result.button;
      return { ...result, panel: result.button };
    },
    hasExistingCustomsValues: () => true,
    isVisible: panel => config.root.querySelectorAll("button").includes(panel),
    isUncovered: (rootNode, button) => button === drawerButton || core.isUncovered(rootNode, button)
  };
  const controller = page.createController({
    root: config.root,
    view: config.view || makeView(),
    core: fixtureCore,
    createObserver: observers.create,
    timeoutMs: config.timeoutMs === undefined ? 30 : config.timeoutMs,
    restoreDelayMs: config.restoreDelayMs === undefined ? 0 : config.restoreDelayMs
  });
  const messages = [];
  controller.onStateChange((message) => messages.push(message));
  return { controller, observers, messages };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("页面脚本导出可驱动且可在 Node 中 require（require 时不触碰 document/window）", () => {
  assert.equal(typeof page.createController, "function");
  assert.equal(typeof page.runQuickConfirm, "function");
  assert.equal(page.HOST_ID, "qsdAliExpressConfirmAttributesButton");
  assert.deepEqual(Object.assign({}, page.STATUS_TEXT), {
    idle: "确认属性",
    opening: "正在打开…",
    confirming: "正在确认…",
    done: "操作完成"
  });
});

test("正常流程：状态序列恰为正在打开→正在确认→操作完成，两次点击各一次", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const root = makeMutableRoot([settings]);
  const fixture = makeControllerFixture({ root });
  t.onTestFinished(() => fixture.controller.dispose());

  const drawerConfirm = makeClickableButton({ text: "确认", rect: rightSideRect(960) });
  drawerConfirm.onClick = () => root.remove(drawerConfirm);
  // 点击「去设置」后才渲染侧边栏，模拟真实页面
  settings.onClick = () => {
    root.add(drawerConfirm);
    fixture.observers.last().trigger();
  };

  await fixture.controller.runQuickConfirm();

  assert.deepEqual(fixture.messages, ["正在打开…", "正在确认…", "操作完成"]);
  assert.equal(settings.clickCount, 1);
  assert.equal(drawerConfirm.clickCount, 1);
  assert.equal(fixture.controller.isRunning, false);
  assert.equal(fixture.controller.message, "操作完成");
  assert.ok(fixture.observers.disconnectCalls >= 1, "退出路径必须断开 MutationObserver");
});

test("确认并提交：等待侧栏关闭和提交可用，共享执行锁且只提交一次", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const confirm = makeClickableButton({ text: "确认", rect: rightSideRect(960) });
  const submit = makeClickableButton({ text: "提 交", disabled: true });
  const root = makeMutableRoot([settings, submit]);
  const fixture = makeControllerFixture({ root, timeoutMs: 1000 });
  t.onTestFinished(() => fixture.controller.dispose());
  let hit = null;
  root.elementFromPoint = () => hit;

  const operation = fixture.controller.runConfirmAndSubmit();
  const duplicate = fixture.controller.runConfirmAndSubmit();
  fixture.controller.runQuickConfirm();
  root.add(confirm);
  fixture.observers.last().trigger();
  assert.equal(confirm.clickCount, 1);
  assert.equal(submit.clickCount, 0);

  confirm.disabled = true;
  submit.disabled = false;
  hit = submit;
  await wait(125);
  assert.equal(submit.clickCount, 0);

  submit.disabled = true;
  root.remove(confirm);
  await wait(125);
  assert.equal(submit.clickCount, 0);

  hit = null;
  submit.disabled = false;
  await wait(125);
  assert.equal(submit.clickCount, 0);

  hit = submit;
  await Promise.all([operation, duplicate]);
  assert.equal(settings.clickCount, 1);
  assert.equal(submit.clickCount, 1);
  assert.equal(fixture.controller.message, "已触发提交");
});

test("确认并提交：侧栏确认失败时不提交", async (t) => {
  const submit = makeClickableButton({ text: "提交" });
  const fixture = makeControllerFixture({
    root: makeMutableRoot([makeClickableButton({ text: "去设置" }), submit])
  });
  t.onTestFinished(() => fixture.controller.dispose());

  await fixture.controller.runConfirmAndSubmit();

  assert.match(fixture.controller.message, /未找到确认按钮/);
  assert.equal(submit.clickCount, 0);
});

test("确认并提交：原提交按钮被替换时不触发同名按钮", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const submit = makeClickableButton({ text: "提交" });
  const replacement = makeClickableButton({ text: "提交" });
  const root = makeMutableRoot([settings, submit]);
  const confirm = makeClickableButton({ text: "确认", rect: rightSideRect(960) });
  const fixture = makeControllerFixture({ root });
  t.onTestFinished(() => fixture.controller.dispose());
  confirm.onClick = () => {
    root.remove(confirm);
    root.remove(submit);
    root.add(replacement);
  };

  const operation = fixture.controller.runConfirmAndSubmit();
  root.add(confirm);
  fixture.observers.last().trigger();
  await operation;

  assert.match(fixture.controller.message, /手动提交/);
  assert.equal(submit.clickCount, 0);
  assert.equal(replacement.clickCount, 0);
});

test("执行锁：流程未结束时二次触发被忽略，只出现一次「正在打开…」", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const fixture = makeControllerFixture({ root: makeMutableRoot([settings]), timeoutMs: 20 });
  t.onTestFinished(() => fixture.controller.dispose());

  // 不排队、不叠加：第二次调用直接复用正在进行的那次执行
  const first = fixture.controller.runQuickConfirm();
  const second = fixture.controller.runQuickConfirm();
  await Promise.all([first, second]);

  assert.equal(fixture.messages.filter((message) => message === "正在打开…").length, 1);
  assert.equal(settings.clickCount, 1);
  assert.equal(fixture.controller.isRunning, false);
});

test("超时：侧边栏从不出现时状态含「未找到确认按钮」，且从未点击任何「确认」", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const presetConfirm = makeClickableButton({ text: "确认", rect: rightSideRect(900) });
  const fixture = makeControllerFixture({
    root: makeMutableRoot([settings, presetConfirm]),
    timeoutMs: 25
  });
  t.onTestFinished(() => fixture.controller.dispose());

  await fixture.controller.runQuickConfirm();

  assert.ok(
    fixture.messages.some((message) => message.includes("未找到确认按钮")),
    "超时后必须给出含「未找到确认按钮」的反馈"
  );
  assert.equal(settings.clickCount, 1);
  assert.equal(presetConfirm.clickCount, 0);
  assert.equal(fixture.controller.isRunning, false);
  assert.ok(fixture.observers.disconnectCalls >= 1);
});

test("失败恢复：经过 restoreDelayMs 后文案回到「确认属性」", async (t) => {
  const fixture = makeControllerFixture({
    root: makeMutableRoot([makeClickableButton({ text: "去设置" })]),
    timeoutMs: 15,
    restoreDelayMs: 5
  });
  t.onTestFinished(() => fixture.controller.dispose());

  await fixture.controller.runQuickConfirm();

  assert.ok(fixture.controller.message.includes("未找到确认按钮"));
  assert.notEqual(fixture.controller.message, "确认属性");

  await wait(30);

  assert.equal(fixture.controller.message, "确认属性");
});

test("「去设置」缺失：显示未找到去设置的错误，不挂观察者也不点击", async (t) => {
  const otherConfirm = makeClickableButton({ text: "确认", rect: rightSideRect(900) });
  const fixture = makeControllerFixture({ root: makeMutableRoot([otherConfirm]) });
  t.onTestFinished(() => fixture.controller.dispose());

  await fixture.controller.runQuickConfirm();

  assert.match(fixture.controller.message, /未找到/);
  assert.match(fixture.controller.message, /去设置/);
  assert.equal(fixture.observers.created, 0, "定位失败时不应创建 MutationObserver");
  assert.equal(otherConfirm.clickCount, 0);
  assert.equal(fixture.controller.isRunning, false);
});

test("歧义：两个「去设置」都带「海关监管属性」祖先时不点击任何按钮", async (t) => {
  const firstGroup = makeContainer({ label: "海关监管属性", children: [makeClickableButton({ text: "去设置" })] });
  const secondGroup = makeContainer({ label: "海关监管属性", children: [makeClickableButton({ text: "去设置" })] });
  const fixture = makeControllerFixture({
    root: makeMutableRoot([firstGroup.children[0], secondGroup.children[0]])
  });
  t.onTestFinished(() => fixture.controller.dispose());

  await fixture.controller.runQuickConfirm();

  assert.match(fixture.controller.message, /不唯一|多个/);
  assert.equal(firstGroup.children[0].clickCount, 0);
  assert.equal(secondGroup.children[0].clickCount, 0);
  assert.equal(fixture.observers.created, 0);
  assert.equal(fixture.controller.isRunning, false);
});

test("异常路径：按钮 click() 抛异常时仍然释放执行锁并断开观察者", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const root = makeMutableRoot([settings]);
  const fixture = makeControllerFixture({ root, timeoutMs: 20 });
  t.onTestFinished(() => fixture.controller.dispose());

  const drawerConfirm = makeClickableButton({
    text: "确认",
    rect: rightSideRect(960),
    onClick: () => {
      throw new Error("boom");
    }
  });
  settings.onClick = () => {
    root.add(drawerConfirm);
    fixture.observers.last().trigger();
  };

  await fixture.controller.runQuickConfirm();

  assert.equal(drawerConfirm.clickCount, 1);
  assert.equal(fixture.controller.isRunning, false, "异常路径漏放锁会让按钮永久失效");
  assert.ok(fixture.observers.disconnectCalls >= 1);

  // 人工关闭上一次仍打开的侧栏后，可以再次开始一轮新流程。
  root.remove(drawerConfirm);
  drawerConfirm.clickCount = 0;
  const openingBefore = fixture.messages.filter((message) => message === "正在打开…").length;
  await fixture.controller.runQuickConfirm();
  assert.equal(fixture.messages.filter((message) => message === "正在打开…").length, openingBefore + 1);
  assert.equal(fixture.controller.isRunning, false);
});

test("基线正确性：页面预先存在的可见「确认」不会被当成侧边栏目标", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const presetRight = makeClickableButton({ text: "确认", rect: rightSideRect(1100) });
  const presetLeft = makeClickableButton({ text: "确认", rect: rightSideRect(120) });
  const drawerConfirm = makeClickableButton({ text: "确认", rect: rightSideRect(980) });
  const root = makeMutableRoot([settings, presetRight, presetLeft]);
  const fixture = makeControllerFixture({ root });
  t.onTestFinished(() => fixture.controller.dispose());

  drawerConfirm.onClick = () => root.remove(drawerConfirm);
  settings.onClick = () => {
    root.add(drawerConfirm);
    fixture.observers.last().trigger();
  };

  await fixture.controller.runQuickConfirm();

  assert.equal(drawerConfirm.clickCount, 1);
  assert.equal(presetRight.clickCount, 0, "基线中已存在的右侧「确认」不是侧边栏目标");
  assert.equal(presetLeft.clickCount, 0);
  assert.equal(fixture.controller.message, "操作完成");
});

test("侧边栏出现多个新「确认」时立即停止，不点击任何候选", async (t) => {
  const settings = makeClickableButton({ text: "去设置" });
  const root = makeMutableRoot([settings]);
  const fixture = makeControllerFixture({ root });
  t.onTestFinished(() => fixture.controller.dispose());

  // 两个候选同时出现：按规格必须停止等待并且一个都不点
  const first = makeClickableButton({ text: "确认", rect: rightSideRect(940) });
  const second = makeClickableButton({ text: "确认", rect: rightSideRect(1120) });
  settings.onClick = () => {
    root.add(first);
    root.add(second);
    fixture.observers.last().trigger();
  };

  await fixture.controller.runQuickConfirm();

  assert.match(fixture.controller.message, /无法唯一|多个|人工/);
  assert.equal(first.clickCount, 0);
  assert.equal(second.clickCount, 0);
  assert.equal(fixture.controller.isRunning, false);
});

// ============================================================== Task 3：Manifest 接入
// 内容脚本的加载范围是「防误点」的第一道闸门：按钮只允许出现在商品发布页，
// 而核心文件必须先于页面脚本加载，否则页面脚本拿不到 globalThis 上的定位逻辑。

import fs from "node:fs";
import path from "node:path";

const manifestPath = path.join(__dirname, "../../public/manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const TARGET_URL_PATTERN = "https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish*";

function findContentScriptEntry(matchesUrl) {
  return (manifest.content_scripts || []).find(
    (entry) => Array.isArray(entry.matches) && entry.matches.includes(matchesUrl)
  );
}

test("Manifest 为速卖通商品发布页加载确认属性脚本，且核心文件在前", () => {
  const entry = findContentScriptEntry(TARGET_URL_PATTERN);

  assert.ok(entry, "manifest.json 必须声明目标 AliExpress 页面的内容脚本");
  assert.deepEqual(entry.js, ["aliexpress-quick-confirm-core.js", "aliexpress-quick-confirm.js"]);
  assert.equal(entry.run_at, "document_idle");
});

test("Manifest 的速卖通匹配范围只覆盖商品发布页", () => {
  const entry = findContentScriptEntry(TARGET_URL_PATTERN);

  assert.deepEqual(entry.matches, [TARGET_URL_PATTERN]);
  assert.ok(
    !entry.matches.includes("<all_urls>"),
    "确认属性按钮不能在所有网站注入"
  );
});

test("Manifest 保留原有 <all_urls> 划词脚本", () => {
  const selectionEntry = findContentScriptEntry("<all_urls>");

  assert.ok(selectionEntry, "划词悬浮按钮的 <all_urls> 内容脚本不能被替换掉");
  assert.deepEqual(selectionEntry.js, ["quick-search/content.js"]);
  assert.ok(!manifest.permissions.includes("contextMenus"));
  assert.equal(manifest.manifest_version, 3);
});
