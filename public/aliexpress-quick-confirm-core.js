(function (root) {
  "use strict";

  // 纯逻辑核心：只做文本规范化、候选筛选和位置计算，不读取 document/window，
  // 所有 DOM 能力都从参数注入。这样同一份代码既能注入页面，也能在 Node 里直接测试。
  const GO_TO_SETTINGS_TEXT = "去设置";
  const CONFIRM_TEXT = "确认";
  const CONTEXT_KEYWORD = "海关监管属性";
  const DRAWER_GAP = 12; // 新按钮与参考按钮之间的间距（px）
  const DRAWER_TIMEOUT_MS = 10000; // 等待侧边栏出现的最长时间
  const MAX_ANCESTOR_DEPTH = 200; // 限制祖先遍历深度，避免异常 DOM 造成长时间遍历
  const FALLBACK_POSITION = Object.freeze({ left: 24, bottom: 86 }); // 没有参考按钮时的回退位置

  // 集中错误文案：页面脚本直接展示，测试也按这些关键字断言
  const ERROR_MESSAGES = Object.freeze({
    goToSettingsNotFound: "未找到「去设置」按钮，请确认页面已加载完成后再试。",
    goToSettingsAmbiguous: "页面中存在多个「去设置」按钮，无法通过「海关监管属性」区域唯一确定候选，请人工处理。",
    confirmNotFound: "未找到确认按钮，请稍后重试。",
    confirmAmbiguous: "检测到多个新出现的「确认」按钮，无法唯一确定目标，请人工处理。"
  });

  // 浏览器里空白形态很多（半角空格、全角空格、不换行空格、BOM），显式列出以便阅读
  const WHITESPACE_PATTERN = /[\s\u00a0\u3000\ufeff]+/g;

  function normalizeText(element) {
    if (!element) return "";
    const raw = typeof element.textContent === "string" ? element.textContent : "";
    return raw.replace(WHITESPACE_PATTERN, "");
  }

  function readRect(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") return null;
    try {
      return element.getBoundingClientRect();
    } catch (error) {
      // 单个节点取值失败不应中断整轮定位，交给后续条件判断
      return null;
    }
  }

  function readComputedStyle(element, view) {
    if (!view || typeof view.getComputedStyle !== "function") return null;
    try {
      return view.getComputedStyle(element);
    } catch (error) {
      return null;
    }
  }

  function isAriaDisabled(element) {
    if (!element) return false;
    if (typeof element.getAttribute === "function" && element.getAttribute("aria-disabled") === "true") {
      return true;
    }
    // 兼容直接挂在对象上的写法，仍然只在明确为真时排除
    return element.ariaDisabled === true || element.ariaDisabled === "true";
  }

  function isVisibleButton(element, view, requireClickable = true) {
    if (!element) return false;
    if (String(element.tagName || "").toUpperCase() !== "BUTTON") return false;
    if (requireClickable && (element.disabled || isAriaDisabled(element))) return false;

    // 零尺寸视为隐藏；视口外不算隐藏，规格只要求排除隐藏元素
    const rect = readRect(element);
    if (rect && (!(rect.width > 0) || !(rect.height > 0))) return false;

    const style = readComputedStyle(element, view);
    if (!style) return true; // 拿不到样式时按可见处理，由矩形和文案条件继续把关

    if (String(style.display || "").trim().toLowerCase() === "none") return false;

    const visibility = String(style.visibility || "").trim().toLowerCase();
    if (visibility === "hidden" || visibility === "collapse") return false;

    const opacity = style.opacity;
    if (opacity !== undefined && opacity !== null && opacity !== "" && Number(opacity) === 0) return false;

    const pointerEvents = String(style.pointerEvents || style["pointer-events"] || "");
    if (requireClickable && pointerEvents.trim().toLowerCase() === "none") return false;

    return true;
  }

  function collectButtons(root) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    let nodes;
    try {
      nodes = root.querySelectorAll("button");
    } catch (error) {
      return [];
    }
    if (!nodes) return [];
    return Array.prototype.slice.call(nodes);
  }

  // 从最近的父级向上找第一个包含关键词的祖先；循环祖先链会导致死循环，所以用 Set 去重
  function hasContextAncestor(element, keyword) {
    const seen = new Set();
    let current = element ? element.parentElement : null;
    let depth = 0;
    while (current && depth < MAX_ANCESTOR_DEPTH) {
      if (seen.has(current)) return false;
      seen.add(current);
      if (normalizeText(current).indexOf(keyword) !== -1) return true;
      current = current.parentElement || null;
      depth += 1;
    }
    return false;
  }

  function findGoToSettingsButton(root, view) {
    const candidates = collectButtons(root).filter(function (element) {
      return normalizeText(element) === GO_TO_SETTINGS_TEXT && isVisibleButton(element, view);
    });

    if (candidates.length === 0) return { button: null, error: ERROR_MESSAGES.goToSettingsNotFound };
    if (candidates.length === 1) return { button: candidates[0], error: null };

    // 多个同名按钮时只保留位于「海关监管属性」区域内的候选，绝不降级为点第一个
    const contextual = candidates.filter(function (element) {
      return hasContextAncestor(element, CONTEXT_KEYWORD);
    });
    if (contextual.length === 1) return { button: contextual[0], error: null };

    return { button: null, error: ERROR_MESSAGES.goToSettingsAmbiguous };
  }

  function toBaselineSet(baseline) {
    if (baseline instanceof Set) return baseline;
    if (baseline && typeof baseline[Symbol.iterator] === "function") return new Set(baseline);
    return new Set(); // null / undefined 视为空基线
  }

  function findNewDrawerConfirmButton(root, view, baseline, requireClickable = true) {
    const baselineSet = toBaselineSet(baseline);
    const viewportWidth = view && Number.isFinite(view.innerWidth) ? view.innerWidth : 0;

    const candidates = collectButtons(root).filter(function (element) {
      if (normalizeText(element) !== CONFIRM_TEXT) return false;
      if (!isVisibleButton(element, view, requireClickable)) return false;
      // 点击「去设置」前就存在的按钮不是侧边栏新弹出的目标
      if (baselineSet.has(element)) return false;

      const rect = readRect(element);
      const left = rect && Number.isFinite(rect.left) ? rect.left : 0;
      // 侧边栏位于视口右侧，关闭动画也可能将节点保留在视口外。
      return left >= viewportWidth / 2 && left < viewportWidth;
    });

    if (candidates.length === 0) return { button: null, error: ERROR_MESSAGES.confirmNotFound };
    if (candidates.length === 1) return { button: candidates[0], error: null };

    return { button: null, error: ERROR_MESSAGES.confirmAmbiguous };
  }

  function findSubmitButton(root, view, requireUnique = false) {
    let submitButton = null;
    let lowestBottom = 0;

    for (const button of collectButtons(root)) {
      if (normalizeText(button) !== "提交") continue;
      if (!isVisibleButton(button, view, false)) continue;

      const rect = readRect(button);
      if (!rect || rect.top >= view.innerHeight || rect.left >= view.innerWidth || rect.left + rect.width <= 0) continue;

      // 页面底部的提交按钮可能暂时禁用，仍可用来定位。
      const bottom = Math.min(rect.top + rect.height, view.innerHeight);
      if (bottom <= 0) continue;
      if (requireUnique && submitButton) return null;
      if (bottom <= lowestBottom) continue;
      submitButton = button;
      lowestBottom = bottom;
    }

    return submitButton;
  }

  function isUncovered(root, button) {
    if (typeof root.elementFromPoint !== "function") return true;
    const rect = readRect(button);
    if (!rect) return false;
    const hit = root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === button || (hit !== null && button.contains(hit));
  }

  function calculateFloatingPosition(referenceRect, viewportHeight, gap) {
    if (!referenceRect) return Object.assign({}, FALLBACK_POSITION);

    const spacing = typeof gap === "number" && Number.isFinite(gap) ? gap : DRAWER_GAP;
    const height = typeof viewportHeight === "number" && Number.isFinite(viewportHeight) ? viewportHeight : 0;

    // left 指向提交按钮的水平中心，页面再将浮钮向左平移自身宽度的一半。
    return {
      left: Math.round(referenceRect.left + referenceRect.width / 2),
      bottom: Math.round(height - referenceRect.top + spacing)
    };
  }

  const api = {
    GO_TO_SETTINGS_TEXT: GO_TO_SETTINGS_TEXT,
    CONFIRM_TEXT: CONFIRM_TEXT,
    CONTEXT_KEYWORD: CONTEXT_KEYWORD,
    DRAWER_GAP: DRAWER_GAP,
    DRAWER_TIMEOUT_MS: DRAWER_TIMEOUT_MS,
    MAX_ANCESTOR_DEPTH: MAX_ANCESTOR_DEPTH,
    FALLBACK_POSITION: FALLBACK_POSITION,
    ERROR_MESSAGES: ERROR_MESSAGES,
    normalizeText: normalizeText,
    isVisibleButton: isVisibleButton,
    findGoToSettingsButton: findGoToSettingsButton,
    findNewDrawerConfirmButton: findNewDrawerConfirmButton,
    findSubmitButton: findSubmitButton,
    isUncovered: isUncovered,
    calculateFloatingPosition: calculateFloatingPosition
  };

  if (typeof module === "object" && module && module.exports) module.exports = api;
  root.QsdAliExpressQuickConfirm = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
