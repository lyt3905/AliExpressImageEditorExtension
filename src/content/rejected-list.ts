export interface RejectedItem {
  productId: string;
  channelId: string;
  url: string;
  title: string;
  reason: string;
}

interface RejectedPage {
  ok: boolean;
  error?: string;
  shop: string;
  items: RejectedItem[];
}

/** Injected by chrome.scripting; all runtime dependencies must live inside this function. */
export async function readRejectedPage(identityOnly = false): Promise<RejectedPage> {
  const fail = (error: string): RejectedPage => ({ ok: false, error, shop: '', items: [] });
  if (location.origin !== 'https://csp.aliexpress.com' || location.pathname.replace(/\/$/, '') !== '/ait/cn_pop/itemManagement/pop_product_manage') return fail('请打开卖家后台商品管理页。');
  const address = location.href;
  const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim() || '';
  function visible(node: Element) {
    for (let el: Element | null = node; el; el = el.parentElement) {
      if (el.matches('[hidden],[aria-hidden="true"]')) return false;
      const css = getComputedStyle(el);
      if (css.display === 'none' || css.visibility === 'hidden') return false;
    }
    return true;
  }
  const tab = () => Array.from(document.querySelectorAll(
    '[role=tab][aria-selected=true],.next-tabs-tab.active,.next-tabs-tab.next-tabs-tab-active,.ant-tabs-tab-active,[role=tab].active',
  )).find(el => visible(el) && el.getAttribute('aria-selected') !== 'false' && /^审核不通过(?:\s*[（(]?\s*\d+\+?\s*[）)]?)?$/.test(text(el)));
  const selectedTab = tab();
  if (!selectedTab) return fail('请在商品管理中选中「审核不通过」。');
  const panelId = selectedTab.getAttribute('aria-controls');
  const root = panelId ? document.getElementById(panelId) : document;
  if (!root || (root instanceof Element && !visible(root))) return fail('请等待商品列表加载。');
  const getShop = () => {
    const values = [...new URL(location.href).searchParams.getAll('channelId'),
      ...Array.from(document.querySelectorAll<HTMLInputElement>('input[name=channelId],select[name=channelId]'), el => el.value),
      ...Array.from(document.querySelectorAll('[aria-selected=true][data-channel-id],[data-current-channel-id]'))
        .filter(visible).map(el => el.getAttribute('data-current-channel-id') || el.getAttribute('data-channel-id'))].filter(Boolean);
    return new Set(values).size > 1 ? 'conflict' : values[0] || '';
  };
  const currentShop = getShop();
  if (currentShop && !/^\d+$/.test(currentShop)) return fail('店铺标识不一致，请核对当前店铺。');
  const scope = () => JSON.stringify([location.href, getShop(),
    ...Array.from(root.querySelectorAll('input:not([type=checkbox]):not([type=radio]),select'), el => (el as HTMLInputElement).value),
    ...Array.from(root.querySelectorAll('[aria-current=page],.next-pagination-item.next-current,.ant-pagination-item-active'), text)]);
  const signature = scope();
  const editPath = '/ait/cn_pop/item_product/product_publish';
  const products = new Map<string, RejectedItem>();
  let shop = currentShop;
  const rows = () => Array.from(root.querySelectorAll('tbody tr,[role=row],[data-product-id]'))
    .filter(el => visible(el) && !el.closest('thead') && !el.querySelector('[role=columnheader]') &&
      (el.matches('tr,[role=row]') || !el.closest('tr,[role=row]')));
  function collect() {
    if (tab() !== selectedTab || scope() !== signature) throw Error('列表或店铺已切换，请重新读取本页。');
    for (const row of rows()) {
      const edit = Array.from(row.querySelectorAll('a,button,[role=button],span')).find(el =>
        visible(el) && /^编辑(?:商品)?$/.test(text(el)) && !el.matches(':disabled,[aria-disabled=true]'));
      if (!edit) {
        if (identityOnly) continue;
        if (row.matches('[data-product-id],[data-row-key]') || /(?:商品\s*ID|Product\s*ID)\s*[:：]?\s*\d+/i.test(text(row)))
          throw Error('部分商品没有可用的编辑入口，请检查本页。');
        continue;
      }
      const link = edit.closest('a') || edit;
      const raw = link.getAttribute('href')?.trim();
      const rowId = row.getAttribute('data-product-id') || row.getAttribute('data-row-key') || row.querySelector('[data-product-id]')?.getAttribute('data-product-id') ||
        /(?:商品\s*ID|Product\s*ID|\bID)\s*[:：]\s*(\d+)/i.exec(text(row))?.[1] || '';
      const url = raw && raw !== '#' && !/^javascript:/i.test(raw) ? new URL(raw, address) : null;
      if (url && (url.origin !== location.origin || url.pathname !== editPath || url.username || url.password ||
        url.searchParams.getAll('productId').length !== 1 || url.searchParams.getAll('channelId').length > 1)) throw Error('商品编辑入口无法核实。');
      if (identityOnly && !url?.searchParams.get('channelId')) continue;
      const productId = url?.searchParams.get('productId') || rowId;
      const channelId = url?.searchParams.get('channelId') || currentShop;
      if (!/^\d+$/.test(productId) || !/^\d+$/.test(channelId) || (rowId && rowId !== productId) || (shop && shop !== channelId)) {
        throw Error('无法核对每行的商品 ID 和店铺，请重新检查列表。');
      }
      shop = channelId;
      if (identityOnly) continue;
      const target = url || new URL(editPath, address);
      target.searchParams.set('productId', productId);
      target.searchParams.set('channelId', channelId);
      const cells = Array.from(row.querySelectorAll('td,[role=cell]'));
      const headers = Array.from(row.closest('table,[role=table]')?.querySelectorAll('thead th,[role=columnheader]') || []);
      const field = (selector: string, name: RegExp) => text(row.querySelector(selector)) || text(cells[headers.findIndex(el => name.test(text(el)))]);
      const title = row.querySelector('.ait-product-card-title[aria-label]')?.getAttribute('aria-label') || field('[data-field=title],.product-title,.item-title', /商品(?:名称|标题|信息)|产品名称/);
      const reason = field('[data-field=reason],.reject-reason,.audit-reason', /(?:驳回|不通过|拒绝)原因/) ||
        /(?:驳回|不通过|拒绝)原因\s*[:：]\s*(.+?)(?:\s*编辑|$)/.exec(text(row))?.[1] || '';
      products.set(productId, { productId, channelId, url: target.href, title, reason });
    }
  }
  if (identityOnly) {
    try {
      collect();
      return shop ? { ok: true, shop, items: [] } : fail('无法核实当前店铺，请恢复原商品列表。');
    } catch (error) {
      return fail(error instanceof Error ? error.message : '无法核实当前店铺。');
    }
  }
  // Normal tables keep below-fold rows in the DOM. Virtual tables recycle them while scrolling.
  const virtualSelector = '.rc-virtual-list-holder,.next-virtual-box,[data-virtual-scroll],[class*=virtual-list-holder]';
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(virtualSelector));
  if (root instanceof HTMLElement && root.matches(virtualSelector)) candidates.unshift(root);
  const virtual = candidates
    .find(el => visible(el) && el.clientHeight > 0 && el.scrollHeight > el.clientHeight);
  const previous = virtual?.scrollTop || 0;
  const settle = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  try {
    if (virtual) {
      let reachedEnd = false;
      for (let pos = 0, steps = 0; steps < 300; steps++) {
        virtual.scrollTop = pos;
        await settle();
        collect();
        if (virtual.scrollTop + virtual.clientHeight >= virtual.scrollHeight - 1) { reachedEnd = true; break; }
        pos = virtual.scrollTop + Math.max(1, Math.floor(virtual.clientHeight * 0.8));
      }
      if (!reachedEnd) return fail('未能读取整页商品，请重新加载列表。');
    } else collect();
    if (!products.size) return fail('当前筛选没有可读取的商品，请确认列表已加载。');
    return { ok: true, shop, items: Array.from(products.values()) };
  } catch (error) {
    return fail(error instanceof Error ? error.message : '读取本页失败。');
  } finally {
    if (virtual) virtual.scrollTop = previous;
  }
}
