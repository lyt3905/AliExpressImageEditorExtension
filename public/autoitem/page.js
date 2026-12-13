(() => {
  if (window !== window.top) return;

  async function request(path, options) {
    const response = await fetch(`/api${path}`, {
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
      ...options,
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("请重新登录商品管理系统。");
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.message || `管理系统请求失败（${response.status}）。`);
    }
    return response;
  }

  function count(response, header) {
    const raw = response.headers.get(`x-dianxiaomi-${header}-count`);
    return raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  }

  const api = {
    async currentShop() {
      const { data } = await (await request("/auth/me")).json();
      const header = document.querySelector(".shop-selector-trigger");
      const displayed = header?.querySelector(".shop-selector-name")?.textContent.trim();
      if (header?.disabled || !displayed || displayed !== data.selectedShopName) {
        throw new Error("页面显示的店铺与当前登录店铺不一致，请刷新后再试。");
      }
      return { id: data.selectedShopId, name: data.selectedShopName };
    },
    async pending(page, size) {
      const query = new URLSearchParams({ status: "READY_TO_PUBLISH", page, size });
      return (await (await request(`/admin/products?${query}`)).json()).data;
    },
    async export(ids) {
      const response = await request("/admin/products/dianxiaomi-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      return {
        data: await response.blob(),
        exported: count(response, "exported"),
        selected: count(response, "selected"),
        skipped: count(response, "skipped-not-ready"),
      };
    },
  };

  function connect() {
    const port = chrome.runtime.connect({ name: "autoitem-submit" });
    const waiting = [];
    const received = [];
    let disconnected = false;
    function receive(message) {
      const reader = waiting.shift();
      if (reader) reader(message);
      else received.push(message);
    }
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError;
      disconnected = true;
      receive({ type: "error", message: error?.message || "本地连接已关闭，请检查运行日志。" });
    });
    async function next() {
      const message = received.shift() ??
        (disconnected ? { type: "error", message: "本地连接已关闭。" } :
          await new Promise(resolve => waiting.push(resolve)));
      if (message.type === "error") {
        throw Object.assign(new Error(message.message), { file: message.file });
      }
      return message;
    }
    return {
      async send(message) {
        if (!disconnected) port.postMessage(message);
        return next();
      },
      next,
      close: () => port.disconnect(),
    };
  }

  function downloadBackup(blob, shopId) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `店小秘-店铺${shopId}-备用-${Date.now()}.xlsx`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const host = document.createElement("span");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    :host { display: inline-flex; gap: 8px; align-items: center; min-width: 0; }
    button { background: #137265; border: 0; border-radius: 6px; color: white;
      cursor: pointer; font: inherit; height: 32px; padding: 0 14px; white-space: nowrap; }
    button:hover { background: #0f5c52; }
    button[data-image-audit] { background: #28488a; }
    button[data-image-audit]:hover { background: #20396e; }
    button:focus-visible { outline: 2px solid #137265; outline-offset: 2px; }
    button:disabled { opacity: .65; cursor: wait; }
    output { color: #333; max-width: 380px; overflow-wrap: anywhere; font-size: 13px; }
    output[data-error] { color: #a52621; }`;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "导出并提交";
  const status = document.createElement("output");
  const audit = createImageAuditControls({ currentShop: api.currentShop, connect });
  audit.button.setAttribute("data-image-audit", "");
  shadow.append(style, button, status, audit.button, audit.status);

  function report(message, isError = false, detail = "") {
    status.textContent = message;
    status.toggleAttribute("data-error", isError);
    status.title = detail;
  }

  button.addEventListener("click", async event => {
    if (!event.isTrusted || button.disabled || location.pathname !== "/products") return;
    button.disabled = true;
    let connection;
    try {
      const result = await autoItemFlow.run(api, message => {
        connection ??= connect();
        return connection.send(message);
      }, report, downloadBackup);
      if (result.type === "empty") {
        report(result.message);
        return;
      }
      if (result.type !== "started") throw new Error("连接器返回了未知状态。");
      report(`${result.shop} · AutoItem 正在处理，可在店小秘窗口处理登录提示。`,
        false, result.file);
      const completion = await connection.next();
      report(completion.message, completion.type !== "done", completion.log);
      document.querySelector("button.product-list-query-action, .product-list-query-action button")?.click();
    } catch (error) {
      report(error.message, true, error.file);
    } finally {
      connection?.close();
      button.disabled = false;
    }
  });

  function mount() {
    if (location.pathname !== "/products") {
      audit.sync();
      host.remove();
      return;
    }
    const anchor = document.querySelector(".toolbar-actions .toolbar-export-button");
    if (anchor && host.parentElement !== anchor.parentElement) anchor.after(host);
    if (anchor) {
      const shopName = document.querySelector(".shop-selector-trigger .shop-selector-name")?.textContent.trim();
      audit.sync(shopName);
    }
  }
  new MutationObserver(mount).observe(document.body, { childList: true, characterData: true, subtree: true });
  mount();
})();
