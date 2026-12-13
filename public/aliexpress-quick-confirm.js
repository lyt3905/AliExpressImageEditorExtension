/**
 * 速卖通商品发布页「确认属性」快捷操作。
 *
 * 页面结构：商品编辑表单里有一处「去设置」按钮，点击后右侧弹出属性侧边栏，
 * 侧边栏底部才是真正要点的「确认」。手工流程需要滚动 + 找按钮，容易点错地方。
 *
 * 这里的做法严格按两步走：找到唯一「去设置」→ 点击 → 只在「点击后新出现」的
 * 右侧「确认」里找唯一候选 → 点击。任何一步出现歧义都停止并提示人工处理，
 * 绝不退化为「点第一个」。
 *
 * 为了能脱离浏览器验证，逻辑集中在 createController 里，所有环境能力从 deps 注入；
 * 文件底部才做浏览器侧挂载（Shadow DOM 按钮 + 跟随定位）。
 */
(function (root) {
  "use strict";

  const HOST_ID = "qsdAliExpressConfirmAttributesButton";
  const MAX_Z_INDEX = 2147483647;
  // 失败/成功文案停留一会再恢复，避免一闪而过看不清
  const DEFAULT_RESTORE_DELAY_MS = 1500;
  const SUBMIT_RECHECK_MS = 100;
  const FALLBACK_LEFT = 24;
  const FALLBACK_BOTTOM = 86;
  const SUBMIT_LABEL = "确认并提交";
  const SUBMIT_UNAVAILABLE = "无法确定原「提交」按钮，请手动提交。";
  const SUBMIT_TIMEOUT = "等待侧栏关闭或「提交」可用超时，请检查后手动提交。";

  // 按钮文案就是状态载体：禁用期间显示进行中的步骤，用户能从按钮本身看出进度
  const STATUS_TEXT = Object.freeze({
    idle: "确认属性",
    opening: "正在打开…",
    confirming: "正在确认…",
    done: "操作完成"
  });

  // 控制器内部状态（不导出，避免和按钮文案混淆）
  const STATE = Object.freeze({
    idle: "idle",
    running: "running"
  });

  // 页面脚本自身的异常兜底文案；业务错误一律用 core.ERROR_MESSAGES
  const UNEXPECTED_ERROR = "操作失败，请人工复核。";

  function resolveCore() {
    return root && root.QsdAliExpressQuickConfirm ? root.QsdAliExpressQuickConfirm : null;
  }

  // ------------------------------------------------------------------ 纯逻辑控制器

  /**
   * deps = {
   *   root,                     // document 或等价根节点，必须有 querySelectorAll("button")
   *   view,                     // window 或等价对象，需要有 innerWidth/getComputedStyle
   *   core,                     // 定位逻辑模块（aliexpress-quick-confirm-core.js）
   *   createObserver,           // (callback) => MutationObserver 实例，缺省用全局 MutationObserver
   *   timeoutMs,                // 等待侧边栏「确认」的上限，默认 core.DRAWER_TIMEOUT_MS
   *   restoreDelayMs,           // 状态文案恢复延迟，默认 DEFAULT_RESTORE_DELAY_MS
   *   observeTarget             // 观察对象，默认 root
   * }
   */
  function createController(deps) {
    const config = deps || {};
    const rootNode = config.root;
    const view = config.view;
    const core = config.core || resolveCore();
    if (!rootNode || !view || !core) {
      throw new Error("createController 需要 root、view、core");
    }

    const timeoutMs =
      typeof config.timeoutMs === "number" ? config.timeoutMs : core.DRAWER_TIMEOUT_MS;
    const restoreDelayMs =
      typeof config.restoreDelayMs === "number"
        ? config.restoreDelayMs
        : DEFAULT_RESTORE_DELAY_MS;
    const observeTarget = config.observeTarget || rootNode;
    const createObserver =
      typeof config.createObserver === "function"
        ? config.createObserver
        : function (callback) {
            return new MutationObserver(callback);
          };

    let state = STATE.idle;
    let message = STATUS_TEXT.idle;
    let running = false;
    let submitRequested = false;
    let pending = null; // 进行中的执行，用于「执行锁」期间复用同一个结果
    let observer = null;
    let waitTimer = null;
    let restoreTimer = null;
    const listeners = [];

    function notify() {
      // 复制一份再遍历：回调里再次注册/注销也不会打乱本次派发
      const snapshot = listeners.slice();
      for (let index = 0; index < snapshot.length; index += 1) {
        try {
          snapshot[index](message, state, submitRequested);
        } catch (error) {
          // 单个监听器出错不能影响执行流程
        }
      }
    }

    // 只改内部状态，不派发：派发只跟「按钮文案变化」绑定，
    // 这样订阅者看到的序列就是用户真正看到的文案序列。
    function setState(next) {
      state = next;
    }

    function setMessage(next) {
      if (!next || message === next) return;
      message = next;
      notify();
    }

    function onStateChange(callback) {
      if (typeof callback !== "function") return function () {};
      listeners.push(callback);
      return function () {
        const index = listeners.indexOf(callback);
        if (index >= 0) listeners.splice(index, 1);
      };
    }

    function clearWaitTimer() {
      if (waitTimer === null) return;
      clearTimeout(waitTimer);
      waitTimer = null;
    }

    function clearRestoreTimer() {
      if (restoreTimer === null) return;
      clearTimeout(restoreTimer);
      restoreTimer = null;
    }

    function disconnectObserver() {
      if (!observer) return;
      const current = observer;
      observer = null;
      try {
        current.disconnect();
      } catch (error) {
        // 已经断开的观察者再断一次也没关系，但不能把异常抛给页面
      }
    }

    // 记录点击前的「确认」集合：只有点击后新出现的才算侧边栏候选，
    // 否则页面上原有的「确认」（如左侧发布按钮）会被误点。
    function collectBaseline(requireClickable) {
      const baseline = [];
      let candidates = [];
      try {
        candidates = rootNode.querySelectorAll("button") || [];
      } catch (error) {
        candidates = [];
      }
      for (let index = 0; index < candidates.length; index += 1) {
        const element = candidates[index];
        try {
          if (core.normalizeText(element) !== core.CONFIRM_TEXT) continue;
          if (!core.isVisibleButton(element, view, requireClickable)) continue;
          baseline.push(element);
        } catch (error) {
          // 单个节点读取失败时跳过，不影响整体基线
        }
      }
      return baseline;
    }

    function execute(shouldSubmit) {
      return new Promise(function (resolve) {
        let settled = false;
        let confirmClicked = false;
        let waitingForValues = false;
        let panel = null;
        const submitButton = shouldSubmit ? core.findSubmitButton(rootNode, view, true) : null;

        function finish() {
          if (settled) return;
          settled = true;
          resolve();
        }

        function failWith(errorText) {
          if (settled) return;
          setMessage(errorText || UNEXPECTED_ERROR);
          finish();
        }

        function settleConfirmation() {
          if ((panel && core.isVisible(panel, view)) || !core.readCustomsState(rootNode, view).configured) return;
          if (!shouldSubmit) {
            setMessage(STATUS_TEXT.done);
            finish();
            return;
          }
          try {
            const currentSubmit = core.findSubmitButton(rootNode, view, true);
            if (currentSubmit && currentSubmit !== submitButton) {
              failWith(SUBMIT_UNAVAILABLE);
              return;
            }
            if (!currentSubmit || !core.isVisibleButton(currentSubmit, view) ||
                !core.isUncovered(rootNode, currentSubmit)) return;

            // 先结束等待，防止这次点击产生的 DOM 回调再次触发提交。
            finish();
            currentSubmit.click();
            setMessage("已触发提交");
          } catch (error) {
            setMessage(UNEXPECTED_ERROR);
            finish();
          }
        }

        function waitForSubmit(deadline) {
          if (settled || !running) return;
          settleConfirmation();
          if (settled) return;
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            failWith(shouldSubmit ? SUBMIT_TIMEOUT : "尚未读到「已设置」或页面仍有海关属性提示，请人工核对。");
            return;
          }
          // 侧栏动画和遮罩消失可能没有新的 DOM 变更。
          waitTimer = setTimeout(function () {
            waitTimer = null;
            waitForSubmit(deadline);
          }, Math.min(remaining, SUBMIT_RECHECK_MS));
        }

        function onDomChanged() {
          // 结束之后迟到的回调一律忽略，避免点两次
          if (settled || !running) return;
          if (confirmClicked) return;
          let result = null;
          try {
            result = core.readCustomsDrawer(rootNode, view, baseline);
          } catch (error) {
            failWith(UNEXPECTED_ERROR);
            return;
          }
          if (!result) {
            failWith(UNEXPECTED_ERROR);
            return;
          }
          if (result.button && result.panel) {
            const target = result.button;
            waitingForValues = !core.hasExistingCustomsValues(result.panel, view);
            if (waitingForValues || !core.isVisibleButton(target, view) || !core.isUncovered(rootNode, target)) return;
            confirmClicked = true;
            panel = result.panel;
            // 「正在确认…」只在这一刻出现：等待侧边栏的那几秒应当显示「正在打开…」，
            // 否则用户会以为按钮已经在点「确认」了
            setMessage(STATUS_TEXT.confirming);
            try {
              // 节点已唯一确定，先点再收尾；即便 click 抛异常也要靠外层统一放锁
              target.click();
            } catch (error) {
              failWith(UNEXPECTED_ERROR);
              return;
            }
            clearWaitTimer();
            disconnectObserver();
            if (shouldSubmit) setMessage("等待提交…");
            waitForSubmit(Date.now() + timeoutMs);
            return;
          }
          // 只有「还没找到」可以继续等；其余（如多候选歧义）必须立刻停手
          if (result.error && result.error !== core.ERROR_MESSAGES.confirmNotFound) {
            failWith(result.error);
          }
        }

        if (shouldSubmit && !submitButton) {
          failWith(SUBMIT_UNAVAILABLE);
          return;
        }
        const baseline = collectBaseline(false);
        const settings = core.readCustomsState(rootNode, view);
        const existing = core.readCustomsDrawer(rootNode, view, []);
        if (existing.panel || existing.error === core.ERROR_MESSAGES.confirmAmbiguous) {
          failWith(existing.error === core.ERROR_MESSAGES.confirmAmbiguous ? existing.error : "已有海关抽屉，请人工核对。");
          return;
        }
        if (settings.configured) {
          waitForSubmit(Date.now() + timeoutMs);
          return;
        }
        if (!settings.button) {
          failWith(settings.error || core.ERROR_MESSAGES.goToSettingsNotFound);
          return;
        }

        setMessage(STATUS_TEXT.opening);
        try {
          observer = createObserver(onDomChanged);
          observer.observe(observeTarget, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true
          });
        } catch (error) {
          observer = null;
          failWith(UNEXPECTED_ERROR);
          return;
        }

        const deadline = Date.now() + timeoutMs;
        function pollDrawer() {
          waitTimer = null;
          onDomChanged();
          if (settled || confirmClicked) return;
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            failWith(waitingForValues ? "海关属性缺值或需要人工判断。" : core.ERROR_MESSAGES.confirmNotFound);
            return;
          }
          waitTimer = setTimeout(pollDrawer, Math.min(remaining, SUBMIT_RECHECK_MS));
        }
        waitTimer = setTimeout(pollDrawer, Math.min(timeoutMs, SUBMIT_RECHECK_MS));

        // 保持「正在打开…」直到侧边栏里出现唯一「确认」为止，再切到「正在确认…」
        try {
          settings.button.click();
        } catch (error) {
          failWith(UNEXPECTED_ERROR);
        }
        // 这里不能 finish()：点击只是开始等待，真正结束要等观察者找到唯一「确认」
        // 或者超时定时器触发，否则调用方会在侧边栏出现之前就拿到「完成」。
      });
    }

    function scheduleRestore() {
      clearRestoreTimer();
      restoreTimer = setTimeout(function () {
        restoreTimer = null;
        // 恢复到初始态；若此时已开始新一轮执行，下面的幂等判断会保护新文案
        if (message !== STATUS_TEXT.idle) setMessage(STATUS_TEXT.idle);
        if (state !== STATE.running) setState(STATE.idle);
      }, restoreDelayMs);
    }

    function runQuickConfirm(shouldSubmit = false) {
      // 执行锁：进行中再次触发直接忽略，不排队也不会出现第二次「正在打开…」
      if (running) return pending || Promise.resolve();
      running = true;
      submitRequested = shouldSubmit;
      // 上一轮残留的恢复定时器不能覆盖本轮状态
      clearRestoreTimer();
      setState(STATE.running);

      const promise = execute(shouldSubmit).then(
        function () {
          return undefined;
        },
        function () {
          // execute 内部失败已转成文案，这里兜住意外异常
          if (state === STATE.running) setMessage(UNEXPECTED_ERROR);
          return undefined;
        }
      );

      pending = promise.then(function () {
        // 所有退出路径（成功/失败/异常）都在这里释放锁
        clearWaitTimer();
        disconnectObserver();
        running = false;
        pending = null;
        setState(STATE.idle);
        if (message !== STATUS_TEXT.idle) scheduleRestore();
      });

      return pending;
    }

    function dispose() {
      clearWaitTimer();
      clearRestoreTimer();
      disconnectObserver();
      listeners.length = 0;
      running = false;
      pending = null;
      state = STATE.idle;
      message = STATUS_TEXT.idle;
    }

    return {
      runQuickConfirm: runQuickConfirm,
      runConfirmAndSubmit: function () {
        return runQuickConfirm(true);
      },
      onStateChange: onStateChange,
      dispose: dispose,
      get state() {
        return state;
      },
      get message() {
        return message;
      },
      get isRunning() {
        return running;
      }
    };
  }

  // ------------------------------------------------------------------ 浏览器侧挂载

  const BUTTON_CSS = [
    ":host { all: initial; }",
    ".qsd-confirm-actions { display: flex; flex-direction: column; align-items: center; gap: 12px; }",
    ".qsd-confirm-attributes {",
    "  display: inline-flex;",
    "  align-items: center;",
    "  justify-content: center;",
    "  gap: 6px;",
    "  min-width: 128px;",
    "  height: 40px;",
    "  padding: 0 14px;",
    "  border: 0;",
    "  border-radius: 8px;",
    "  background: #2563eb;",
    "  color: #ffffff;",
    '  font-family: -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif;',
    "  font-size: 13px;",
    "  font-weight: 600;",
    "  line-height: 1;",
    "  white-space: nowrap;",
    "  cursor: pointer;",
    "  user-select: none;",
    "  box-sizing: border-box;",
    "  box-shadow: 0 2px 10px rgba(37, 99, 235, 0.35);",
    "}",
    ".qsd-confirm-attributes:hover:not(:disabled) { filter: brightness(1.06); }",
    ".qsd-confirm-attributes:disabled { cursor: default; opacity: 0.72; }",
    ".qsd-confirm-attributes__icon { display: block; width: 16px; height: 16px; flex: none; }",
    ".qsd-confirm-attributes__label { pointer-events: none; }"
  ].join("\n");

  let mounted = null; // 已挂载实例：同一页面只允许一个按钮

  // 扩展重新加载后 chrome.runtime 可能失效，取图标失败不能影响按钮创建
  function readExtensionURL(path) {
    try {
      if (typeof chrome !== "object" || !chrome || !chrome.runtime) return "";
      if (typeof chrome.runtime.getURL !== "function") return "";
      return chrome.runtime.getURL(path) || "";
    } catch (error) {
      return "";
    }
  }

  function readRect(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") return null;
    try {
      const rect = element.getBoundingClientRect();
      if (!rect) return null;
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      };
    } catch (error) {
      return null;
    }
  }

  function mountFloatingButton(options) {
    const config = options || {};
    if (typeof document === "undefined" || typeof window === "undefined") return null;
    if (!document.body) return null;
    if (mounted) return mounted.controller;

    // 绝不重复创建：宿主放 light DOM，方便 getElementById 判定与复用
    const existing = document.getElementById(HOST_ID);
    if (existing) {
      if (existing.qsdConfirmController) return existing.qsdConfirmController;
      return null;
    }

    const coreApi = config.core || resolveCore();
    if (!coreApi) return null;

    const controller = createController({
      root: document,
      view: window,
      core: coreApi
    });

    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "all:initial;position:fixed;left:" +
      FALLBACK_LEFT +
      "px;bottom:" +
      FALLBACK_BOTTOM +
      "px;z-index:" +
      MAX_Z_INDEX +
      ";";

    // 内部按钮用 Shadow DOM 隔离，页面样式改不动它
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = BUTTON_CSS;
    shadow.appendChild(style);

    const actions = document.createElement("div");
    actions.className = "qsd-confirm-actions";
    shadow.appendChild(actions);
    const iconURL = readExtensionURL("quick-search/confirm-icon.png");

    function appendAction(text, title, run) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "qsd-confirm-attributes";
      button.title = title;
      button.setAttribute("aria-label", text);

      if (iconURL) {
        const icon = document.createElement("img");
        icon.className = "qsd-confirm-attributes__icon";
        icon.alt = "";
        icon.addEventListener("error", function () {
          icon.remove();
        });
        icon.src = iconURL;
        button.appendChild(icon);
      }

      const label = document.createElement("span");
      label.className = "qsd-confirm-attributes__label";
      label.setAttribute("aria-live", "polite");
      label.textContent = text;
      button.appendChild(label);

      button.addEventListener("mousedown", function (event) {
        event.preventDefault(); // 点按钮时不希望清掉页面上已选中的内容
      });
      button.addEventListener("click", function (event) {
        event.stopPropagation();
        run();
      });
      actions.appendChild(button);
      return function (message, running) {
        label.textContent = message || text;
        button.disabled = running;
        button.setAttribute("aria-busy", running ? "true" : "false");
      };
    }

    const updateConfirm = appendAction(
      STATUS_TEXT.idle, "依次点击「去设置」和侧边栏「确认」", controller.runQuickConfirm
    );
    const updateSubmit = appendAction(
      SUBMIT_LABEL, "确认海关属性，等待侧栏关闭后点击页面上的「提交」", controller.runConfirmAndSubmit
    );

    controller.onStateChange(function (nextMessage, state, shouldSubmit) {
      const status = nextMessage === STATUS_TEXT.idle ? "" : nextMessage;
      updateConfirm(shouldSubmit ? "" : status, controller.isRunning);
      updateSubmit(shouldSubmit ? status : "", controller.isRunning);
    });

    // -------------------------------------------------------------- 跟随定位
    let reference = null;
    let resizeObserver = null;
    let lastLeft = FALLBACK_LEFT + "px";
    let lastBottom = FALLBACK_BOTTOM + "px";

    function applyPosition() {
      const position = coreApi.calculateFloatingPosition(
        readRect(reference),
        window.innerHeight,
        coreApi.DRAWER_GAP
      );
      // 只在真的变化时写样式：宿主也在被观察的子树里，重复写入会自激
      const left = position.left + "px";
      const bottom = position.bottom + "px";
      if (left !== lastLeft) {
        host.style.left = left;
        lastLeft = left;
      }
      if (bottom !== lastBottom) {
        host.style.bottom = bottom;
        lastBottom = bottom;
      }
    }

    // 参考按钮可能被框架整体替换成新节点，所以每次都重新比对节点身份
    function bindReference() {
      const next = coreApi.findSubmitButton(document, window);
      if (next === reference) return;
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      reference = next;
      host.style.transform = reference ? "translateX(-50%)" : "";
      if (reference && typeof ResizeObserver === "function") {
        try {
          resizeObserver = new ResizeObserver(function () {
            applyPosition();
          });
          resizeObserver.observe(reference);
        } catch (error) {
          resizeObserver = null; // 退化：只在 DOM 变化与窗口缩放时更新
        }
      }
    }

    function syncPosition() {
      bindReference();
      applyPosition();
    }

    // 发布页是大型 React 应用，表单里每次输入都会产生大量 mutation；
    // 用 requestAnimationFrame 合并成「每帧最多同步一次」，避免每个 mutation 都强制布局
    let syncFrame = null;
    function scheduleSyncPosition() {
      if (syncFrame !== null) return;
      if (typeof requestAnimationFrame !== "function") {
        syncPosition();
        return;
      }
      syncFrame = requestAnimationFrame(function () {
        syncFrame = null;
        syncPosition();
      });
    }

    function cancelScheduledSync() {
      if (syncFrame === null) return;
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(syncFrame);
      }
      syncFrame = null;
    }

    let bodyObserver = null;
    if (typeof MutationObserver === "function") {
      bodyObserver = new MutationObserver(function (records) {
        // 忽略宿主自身产生的属性变化，避免「写样式 → 触发回调」的环路
        const relevant = (records || []).some(function (record) {
          return !record || record.target !== host;
        });
        if (relevant) scheduleSyncPosition();
      });
      try {
        // 子树观察同时覆盖两种需求：参考按钮被替换后重绑定、参考按钮稍后才出现
        bodyObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true
        });
      } catch (error) {
        bodyObserver = null;
      }
    }

    window.addEventListener("resize", scheduleSyncPosition);
    window.addEventListener("scroll", scheduleSyncPosition, true);

    document.body.appendChild(host);
    host.qsdConfirmController = controller; // 二次注入时用于复用同一实例

    mounted = {
      host: host,
      controller: controller,
      teardown: function () {
        window.removeEventListener("resize", scheduleSyncPosition);
        window.removeEventListener("scroll", scheduleSyncPosition, true);
        cancelScheduledSync();
        if (bodyObserver) bodyObserver.disconnect();
        if (resizeObserver) resizeObserver.disconnect();
      }
    };

    syncPosition();
    return controller;
  }

  function unmountFloatingButton() {
    if (!mounted) return;
    const current = mounted;
    mounted = null;
    try {
      current.controller.dispose();
      current.teardown();
      if (current.host && current.host.parentNode) {
        current.host.parentNode.removeChild(current.host);
      }
    } catch (error) {
      // 卸载阶段页面可能正在销毁，异常不外抛
    }
  }

  // 页面级入口：未挂载时静默返回，避免异常冒到页面
  function runQuickConfirm() {
    if (!mounted) return Promise.resolve();
    try {
      return mounted.controller.runQuickConfirm();
    } catch (error) {
      return Promise.resolve();
    }
  }

  const api = {
    HOST_ID: HOST_ID,
    STATUS_TEXT: STATUS_TEXT,
    DEFAULT_RESTORE_DELAY_MS: DEFAULT_RESTORE_DELAY_MS,
    UNEXPECTED_ERROR: UNEXPECTED_ERROR,
    createController: createController,
    mountFloatingButton: mountFloatingButton,
    unmountFloatingButton: unmountFloatingButton,
    runQuickConfirm: runQuickConfirm
  };

  const isCommonJS = typeof module === "object" && module && module.exports;
  if (isCommonJS) {
    module.exports = api;
  } else if (typeof document !== "undefined") {
    // 浏览器侧自动挂载（只挂按钮，绝不自动点击）；DOM 就绪前先等 DOMContentLoaded
    const bootstrap = function () {
      try {
        mountFloatingButton();
      } catch (error) {
        // 挂载失败不影响页面本身
      }
    };
    if (document.body) {
      bootstrap();
    } else {
      document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
    }
  }

  // 同时暴露到全局，方便在控制台排查
  root.QsdAliExpressQuickConfirmPage = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
