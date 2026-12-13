"use strict";

// 划词悬浮按钮：选中文字后弹出各平台搜索按钮
// v1.1：Shadow DOM 隔离样式，支持鼠标拖选/键盘划选，按钮带站点 logo
(() => {
  const MAX_TEXT_LEN = 60; // 超过长度的文字不弹按钮，避免误触
  const SHOW_DELAY = 40; // 防抖毫秒
  const DEFAULT_SITES = [
    { key: "taobao", name: "淘宝" },
    { key: "xianyu", name: "闲鱼" },
    { key: "baidu", name: "百度" }
  ];

  const BAR_CSS = `
    .qsd-bar {
      position: fixed;
      z-index: 2147483647;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 5px 8px;
      background: #fafafa;
      border: 1px solid #e0e0e0;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
      font-size: 12px;
      font-family: -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif;
      box-sizing: border-box;
      max-width: calc(100vw - 16px);
    }
    .qsd-actions {
      display: grid;
      grid-template-columns: repeat(3, max-content);
      gap: 6px;
      align-items: center;
    }
    .qsd-label {
      color: #555;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 150px;
      user-select: none;
    }
    .qsd-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: none;
      border-radius: 6px;
      padding: 4px 9px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      color: #fff;
      white-space: nowrap;
      background: #333;
      font-family: inherit;
      user-select: none;
    }
    .qsd-btn:hover { filter: brightness(1.05); }
    .qsd-logo {
      width: 14px;
      height: 14px;
      border-radius: 3px;
      flex: none;
      display: block;
    }
    .qsd-btn-taobao { background: #c96b42; }
    .qsd-btn-xianyu { background: #d6b94f; color: #333; }
    .qsd-btn-baidu { background: #5875bd; }
    .qsd-btn-bilibili { background: #ca7f98; }
    .qsd-btn-douyin { background: #41424a; }
    .qsd-btn-copy { background: #667085; }
  `;

  let sites = DEFAULT_SITES;
  let host = null;
  let pendingTimer = null;
  let contextInvalidated = false;

  function hasValidExtensionContext() {
    if (contextInvalidated) return false;
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (err) {
      contextInvalidated = true;
      return false;
    }
  }

  function extensionURL(path) {
    try {
      return chrome.runtime.getURL(path);
    } catch (err) {
      contextInvalidated = true;
      return "";
    }
  }

  // 从后台读取站点列表
  try {
    chrome.runtime.sendMessage({ type: "qsd-get-sites" }, (resp) => {
      if (chrome.runtime.lastError) return;
      if (resp && Array.isArray(resp.sites) && resp.sites.length > 0) {
        sites = resp.sites;
      }
    });
  } catch (e) {
    /* 忽略，使用默认站点 */
  }

  function currentSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "";
    return sel.toString().replace(/\s+/g, " ").trim();
  }

  // 选中区域是否在输入框/可编辑区域内（这类选中不弹按钮）
  function selectionInEditable() {
    const sel = window.getSelection();
    if (!sel) return false;
    let node = sel.anchorNode;
    if (node && node.nodeType === 3) node = node.parentNode;
    if (node && node.closest) {
      return !!node.closest(
        "input, textarea, select, [contenteditable='true'], [contenteditable=''], [contenteditable]"
      );
    }
    return false;
  }

  // 选中文字的屏幕范围（用于定位悬浮按钮）
  function getSelectionRect() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    if (rects.length > 0) {
      const first = rects[0];
      const last = rects[rects.length - 1];
      return { left: first.left, right: last.right, bottom: last.bottom, top: first.top };
    }
    const r = range.getBoundingClientRect();
    if (r && (r.width > 0 || r.height > 0)) {
      return { left: r.left, right: r.right, bottom: r.bottom, top: r.top };
    }
    return null;
  }

  function removeBar() {
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
  }

  function clearSelection() {
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (err) {
        // 某些网页会通过权限策略禁用剪贴板 API，继续使用兼容方案。
      }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.cssText = "position:fixed;left:-9999px;top:-9999px;";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("copy failed");
  }

  function showBar(text, anchor) {
    if (!hasValidExtensionContext()) return;
    removeBar();

    host = document.createElement("div");
    host.className = "qsd-host";
    host.style.cssText = "all:initial;position:static;";
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = BAR_CSS;
    shadow.appendChild(style);

    const bar = document.createElement("div");
    bar.className = "qsd-bar";
    bar.setAttribute("role", "toolbar");

    const label = document.createElement("span");
    label.className = "qsd-label";
    label.textContent = text.length > 10 ? text.slice(0, 10) + "…" : text;
    label.title = text;
    bar.appendChild(label);

    const actions = document.createElement("div");
    actions.className = "qsd-actions";
    bar.appendChild(actions);

    sites.forEach((site) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "qsd-btn qsd-btn-" + site.key;
      btn.title = "在" + site.name + "搜索“" + text + "”";

      const img = document.createElement("img");
      img.className = "qsd-logo";
      img.alt = "";
      const iconUrl = extensionURL("icons/sites/" + site.key + ".png");
      img.addEventListener("error", () => img.remove());

      if (iconUrl) {
        img.src = iconUrl;
        btn.appendChild(img);
      }
      btn.appendChild(document.createTextNode(site.name));

      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const query = text;
        removeBar();
        clearSelection();
        try {
          chrome.runtime.sendMessage({ type: "qsd-open", site: site.key, query });
        } catch (err) {
          /* 忽略 */
        }
      });
      actions.appendChild(btn);
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "qsd-btn qsd-btn-copy";
    copyBtn.title = "复制选中的文字";

    const copyImg = document.createElement("img");
    copyImg.className = "qsd-logo";
    copyImg.alt = "";
    const copyIconUrl = extensionURL("icons/sites/copy.png");
    copyImg.addEventListener("error", () => copyImg.remove());
    if (copyIconUrl) {
      copyImg.src = copyIconUrl;
      copyBtn.appendChild(copyImg);
    }
    copyBtn.appendChild(document.createTextNode("复制"));
    copyBtn.addEventListener("mousedown", (e) => e.preventDefault());
    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await copyText(text);
        copyBtn.textContent = "已复制";
        copyBtn.disabled = true;
        setTimeout(() => {
          removeBar();
          clearSelection();
        }, 700);
      } catch (err) {
        copyBtn.textContent = "复制失败";
        setTimeout(removeBar, 1200);
      }
    });
    actions.appendChild(copyBtn);

    shadow.appendChild(bar);
    document.body.appendChild(host);

    // 定位：锚定在选中文字下方，限制在视口内
    const rect = bar.getBoundingClientRect();
    let left = anchor ? anchor.left : 0;
    let top = anchor ? anchor.bottom + 8 : 0;
    if (typeof left !== "number" || isNaN(left)) left = 0;
    if (left + rect.width > window.innerWidth - 8) left = window.innerWidth - rect.width - 8;
    if (left < 8) left = 8;
    if (top + rect.height > window.innerHeight - 8) top = (anchor ? anchor.top : 0) - rect.height - 8;
    if (top < 8) top = 8;
    bar.style.left = left + "px";
    bar.style.top = top + "px";
  }

  // 统一的“尝试展示”入口：防抖后检查选中文字并展示/收起
  function scheduleShow() {
    clearTimeout(pendingTimer);
    if (!hasValidExtensionContext()) {
      removeBar();
      return;
    }
    pendingTimer = setTimeout(() => {
      if (!hasValidExtensionContext()) {
        removeBar();
        return;
      }
      const text = currentSelection();
      if (text && text.length <= MAX_TEXT_LEN && !selectionInEditable()) {
        const anchor = getSelectionRect();
        if (anchor) {
          showBar(text, anchor);
          return;
        }
      }
      removeBar();
    }, SHOW_DELAY);
  }

  // 鼠标划选
  document.addEventListener("mouseup", () => scheduleShow());
  // 键盘划选（Shift+方向键、Ctrl+A 等）
  document.addEventListener("selectionchange", () => scheduleShow());

  // 点击页面其他地方：收起按钮并清除选中
  document.addEventListener("mousedown", (e) => {
    if (host && !host.contains(e.target)) {
      removeBar();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      removeBar();
      clearSelection();
    }
  });

  // 滚动/失焦时收起按钮
  document.addEventListener("scroll", removeBar, true);
  window.addEventListener("blur", removeBar);
})();
