export interface Product {
  channelId: string;
  productId: string;
  title: string;
  reason: string;
  url: string;
}

export interface WorkItem extends Product {
  status: 'queued' | 'scanning' | 'editing' | 'filling' | 'verifying' | 'submitting' | 'review' | 'submitted' | 'unknown' | 'manual' | 'skipped';
  detail?: string;
  tabId?: number;
  editorTabId?: number;
  sessionId?: string;
  before?: string[];
  documentId?: string;
  fillClaimed?: boolean;
  manualEditor?: boolean;
  worker?: string;
  started?: number;
}

export interface WorkflowTask {
  id: string;
  kind: 'single' | 'batch';
  shop: string;
  status: 'draft' | 'running' | 'paused' | 'done';
  epoch: string;
  sourceTab: number;
  windowId: number;
  panelTab?: number;
  direct: boolean;
  items: WorkItem[];
}

export function identifyProduct(raw?: string): Pick<Product,'productId'|'channelId'> | null {
  try {
    const url = new URL(raw ?? '');
    if (url.origin !== 'https://csp.aliexpress.com' || url.pathname !== '/ait/cn_pop/item_product/product_publish') return null;
    const ids = url.searchParams.getAll('productId'), shops = url.searchParams.getAll('channelId');
    if (ids.length !== 1 || shops.length !== 1 || !/^\d+$/.test(ids[0]) || !/^\d+$/.test(shops[0])) return null;
    return {productId: ids[0], channelId: shops[0]};
  } catch { return null; }
}

export function startBatch(task: WorkflowTask, selected: unknown, direct: unknown) {
  if (task.kind !== 'batch' || task.status !== 'draft') throw new Error('该批次已开始');
  if (!Array.isArray(selected) || !selected.length || !selected.every(id => task.items.some(item => item.productId === id)))
    throw new Error('请重新选择本页商品');
  for (const item of task.items) item.status = selected.includes(item.productId) ? 'queued' : 'skipped';
  task.direct = direct === true;
  task.status = 'running';
}

export function submissionAllowed(task: WorkflowTask, item: WorkItem) {
  return task.status === 'running' && task.direct === true && item.status === 'verifying';
}

export function isBusy(item: WorkItem) {
  return ['scanning','editing','filling','verifying','submitting'].includes(item.status);
}

/** Keep using a live draft after an interrupted upload, especially after a slot was freed. */
export function holdsProduct(item: WorkItem) {
  return item.tabId != null && (item.status === 'review' || item.status === 'unknown' ||
    (item.status === 'manual' && item.fillClaimed === true));
}
