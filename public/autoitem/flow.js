(() => {
  const pageSize = 100;
  const chunkSize = 256 * 1024;
  const workbookLimit = 200 * 1024 * 1024;

  async function expectShop(api, id) {
    if ((await api.currentShop()).id !== id) {
      throw new Error("操作期间切换了店铺，请在目标店铺重新操作。");
    }
  }

  async function pendingIds(api, shopId) {
    const ids = new Set();
    let total;
    for (let page = 1; ; page++) {
      await expectShop(api, shopId);
      const result = await api.pending(page, pageSize);
      await expectShop(api, shopId);
      total ??= result.total;
      if (!Number.isSafeInteger(total) || total < 0 || total !== result.total ||
          !Array.isArray(result.items) || (!result.items.length && ids.size !== total)) {
        throw new Error("待导出列表已变化，请重试。");
      }
      for (const item of result.items) {
        if (!Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id) ||
            item.status !== "READY_TO_PUBLISH") {
          throw new Error("待导出列表已变化，请重试。");
        }
        ids.add(item.id);
      }
      if (ids.size >= total) {
        if (ids.size !== total) throw new Error("待导出商品数量不一致，请重试。");
        return [...ids];
      }
    }
  }

  function encode(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  }

  async function run(api, native, report, backup) {
    const shop = await api.currentShop();
    if (!Number.isSafeInteger(shop.id) || shop.id <= 0) {
      throw new Error("请先在管理系统选择店铺。");
    }
    report(`${shop.name} · 正在读取待导出商品…`);
    const ids = await pendingIds(api, shop.id);
    if (ids.length === 0) return { type: "empty", message: `${shop.name}没有待导出商品。` };

    const ready = await native({ type: "begin", shopId: shop.id });
    if (ready.type !== "ready") throw new Error("本地连接器未准备好。");
    await expectShop(api, shop.id);
    report(`${shop.name} · 正在导出 ${ids.length} 件商品…`);
    const result = await api.export(ids);
    const data = result.data;
    try {
      await expectShop(api, shop.id);
      if (result.exported !== ids.length || result.selected !== ids.length || result.skipped !== 0) {
        throw new Error("服务器返回的导出数量与待导出商品数量不一致。");
      }
      if (!data.size || data.size > workbookLimit) throw new Error("Excel 文件大小超出支持范围。");
      report(`${shop.name} · 正在把 Excel 交给 AutoItem…`);
      for (let offset = 0; offset < data.size; offset += chunkSize) {
        const bytes = new Uint8Array(await data.slice(offset, offset + chunkSize).arrayBuffer());
        if ((await native({ type: "chunk", data: encode(bytes) })).type !== "received") {
          throw new Error("连接器未确认收到 Excel 数据。");
        }
      }
      return await native({ type: "finish", size: data.size });
    } catch (error) {
      if (data.size && !error.file) {
        backup(data, shop.id);
        throw new Error(`${error.message} 已发起 Excel 备用下载，请检查后再提交。`);
      }
      throw error;
    }
  }

  globalThis.autoItemFlow = { run };
})();
