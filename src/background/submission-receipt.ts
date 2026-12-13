import { identifyProduct, type WorkItem } from './workflow-state';

const seller = 'https://csp.aliexpress.com';
const successPath = '/ait/cn_pop/itemPublish/publish_success';

export function onReceiptPage(raw?:string) {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.origin === seller && url.pathname.replace(/\/$/,'') === successPath;
  } catch { return false; }
}

export function isReceiptUrl(raw: string | undefined, item: Pick<WorkItem,'productId'|'channelId'>) {
  if (!raw || !onReceiptPage(raw)) return false;
  const params = new URL(raw).searchParams;
  const matches = (name:string, id:string) => /^\d+$/.test(id) &&
    params.getAll(name).length === 1 && params.get(name) === id;
  return matches('productId',item.productId) && matches('channelId',item.channelId);
}

export function isReceiptTab(tab: chrome.tabs.Tab, item: WorkItem) {
  return item.tabId != null && tab.id === item.tabId && tab.status === 'complete' && !tab.pendingUrl &&
    isReceiptUrl(tab.url,item) && tab.title?.trim() === '提交商品基础信息成功';
}

// Save the verified outcome first. Cleanup is best-effort and must never
// change a successful item to a failure or pick a replacement tab by URL.
export async function closeSubmittedTabs(item:WorkItem, inlineReceipt = false) {
  if (item.status !== 'submitted' || item.manualEditor || item.skippedByUser || !item.sessionId) return;
  async function close(id:number | undefined, matches:(tab:chrome.tabs.Tab)=>boolean) {
    if (id == null) return;
    let tab = await chrome.tabs.get(id).catch(() => null);
    // A success toast can be followed immediately by the receipt redirect.
    if (tab && id === item.tabId && inlineReceipt && !isReceiptTab(tab,item) &&
        isReceiptUrl(tab.pendingUrl || tab.url,item)) {
      if (!await waitForReceipt(item)) return;
      tab = await chrome.tabs.get(id).catch(() => null);
      if (!tab || !isReceiptTab(tab,item)) return;
    }
    if (!tab?.url || tab.id !== id || tab.pendingUrl || !matches(tab)) return;
    await chrome.tabs.remove(id).catch(error => console.warn('[AIEE] 关闭已提交标签页失败',error));
  }
  await Promise.all([
    close(item.tabId, tab => {
      if (isReceiptTab(tab,item)) return true;
      const product = identifyProduct(tab.url);
      return inlineReceipt && tab.status === 'complete' && product?.productId === item.productId &&
        product.channelId === item.channelId;
    }),
    close(item.editorTabId, tab => {
      if (!tab.url?.startsWith(chrome.runtime.getURL('editor/index.html?'))) return false;
      const params = new URL(tab.url).searchParams;
      return params.getAll('session').length === 1 && params.get('session') === item.sessionId &&
        params.get('workflow') === '1' && !params.has('manual');
    }),
  ]);
}

// The original document and its executeScript promise can disappear before
// the new document commits. Only observe the same tab, never repeat the click.
export async function waitForReceipt(item:WorkItem) {
  if (item.tabId == null) return false;
  const end = Date.now() + 12000;
  do {
    const tab = await chrome.tabs.get(item.tabId).catch(() => null);
    if (!tab) return false;
    if (isReceiptTab(tab,item)) return true;
    const next = tab.pendingUrl || tab.url;
    const original = identifyProduct(next);
    if (next && !isReceiptUrl(next,item) &&
        (original?.productId !== item.productId || original.channelId !== item.channelId)) return false;
    await new Promise(resolve => setTimeout(resolve,250));
  } while (Date.now() < end);
  return false;
}

// On extension reload the browser session key may already be gone. Check
// the old tab IDs before dropping them, only for recent uncertain submissions.
export async function recoverReceipts(items: WorkItem[]) {
  const candidates = items.filter(item => (item.status === 'unknown' || item.status === 'submitting') &&
    item.fillClaimed && !item.skippedByUser && item.tabId != null &&
    item.progressAt && Date.now() - item.progressAt < 24 * 60 * 60 * 1000);
  if (!candidates.length) return [];
  const tabs = await chrome.tabs.query({url:seller + successPath + '*'}).catch(() => []);
  return candidates.filter(item => tabs.some(tab => isReceiptTab(tab,item)));
}
