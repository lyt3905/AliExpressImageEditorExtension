globalThis.createImageAuditControls = function ({ currentShop, connect }) {
  const shops = new Map([["62店", 4], ["shana1", 7]]);
  const busyStates = new Set(["queued", "running"]);
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "开始审核";
  button.title = "按正式流程审核当前店铺的新商品";
  button.disabled = true;
  const status = document.createElement("output");

  let displayedShop;
  let viewVersion = 0;
  let timer;
  let inFlight = false;
  let tracking = false;

  function report(message, alert = false, file = "") {
    status.textContent = message;
    status.toggleAttribute("data-error", alert);
    status.title = file;
  }

  function update(result) {
    const { state, total, processed, review, report: file, message } = result;
    const progress = total > 0 ? ` · 已处理 ${processed}/${total} 件，待复核 ${review} 件` : "";
    const reportNote = file ? " · 报告在下载文件夹" : "";
    if (state === "idle") {
      report("");
    } else if (busyStates.has(state)) {
      const label = state === "queued" ? "正在准备审核队列" : "正在审核";
      report((message || label) + progress);
      timer = setTimeout(() => request("audit-status"), 3000);
    } else if (state === "done") {
      const label = total ? "审核完成" : message || "没有新商品需要审核";
      report(label + progress + reportNote, false, file);
    } else {
      const label = state === "paused" ? "审核已暂停" : "审核未完成";
      report((message || label) + progress + reportNote, true, file);
    }
  }

  async function request(type) {
    const shopId = shops.get(displayedShop);
    if (inFlight || shopId === undefined) return;
    const version = viewVersion;
    inFlight = true;
    button.disabled = true;
    let connection;
    try {
      const shop = await currentShop();
      if (version !== viewVersion) return;
      if (shop.id !== shopId) throw new Error("当前店铺未配置本地审核。");
      connection = connect();
      const result = await connection.send({ type, shopId });
      if (version !== viewVersion) return;
      if (result.type !== "audit-status") throw new Error("本地连接器未返回审核状态。");
      tracking = busyStates.has(result.state);
      update(result);
    } catch (error) {
      if (version !== viewVersion) return;
      if (tracking) {
        report("暂时无法读取审核进度，正在重试…");
        timer = setTimeout(() => request("audit-status"), 3000);
      } else {
        report(error.message, true);
      }
    } finally {
      connection?.close();
      if (version === viewVersion) {
        inFlight = false;
        button.disabled = tracking;
      }
    }
  }

  button.addEventListener("click", event => {
    if (event.isTrusted && !button.disabled) return request("audit-start");
  });

  return {
    button,
    status,
    sync(name) {
      if (name === displayedShop) return;
      displayedShop = name;
      viewVersion++;
      clearTimeout(timer);
      inFlight = false;
      tracking = false;
      button.disabled = true;
      const configured = shops.has(name);
      report(name && !configured ? "当前店铺未配置本地审核" : "");
      if (configured) void request("audit-status");
    },
  };
};
