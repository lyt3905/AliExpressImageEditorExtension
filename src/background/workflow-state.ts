export interface Product {
  channelId: string;
  productId: string;
  title: string;
  reason: string;
  url: string;
}

export type WorkflowStage = 'download' | 'cutout' | 'compose' | 'fill';

export const stageLabels: Record<WorkflowStage, string> = {
  download:'下载原图', cutout:'抠图', compose:'排版', fill:'上传回填',
};

export const preparationLabels = {
  brand:'等待品牌标志', watermark:'等待水印', images:'加载图层图片', export:'导出主图',
} as const;
export type PreparationPhase = keyof typeof preparationLabels;

export interface WorkItem extends Product {
  preparation?: PreparationPhase;
  progressAt?: number;
  uploadFailed?: boolean;
  retryGallery?: string[];
  skippedByUser?: boolean;
  timings?: Partial<Record<WorkflowStage, number>>;
  status: 'queued' | 'scanning' | 'editing' | 'filling' | 'verifying' | 'submitting' | 'review' | 'submitted' | 'unknown' | 'manual' | 'skipped';
  detail?: string;
  tabId?: number;
  editorTabId?: number;
  sessionId?: string;
  before?: string[];
  documentId?: string;
  fillClaimed?: boolean;
  manualEditor?: boolean;
  templateKey?: string;
  templateName?: string;
  templateHistoryState?: import('./template-history').TemplateHistoryState;
  previousTemplateSession?: string;
  appliedTemplate?: {id:string; version:string};
  worker?: string;
  started?: number;
}

export const itemStatusLabels: Record<WorkItem['status'], string> = {
  queued:'等待处理', scanning:'读取商品', editing:'生成主图', filling:'回填商品图片', verifying:'核对图片与属性',
  submitting:'正在提交', review:'待你提交', submitted:'已提交', unknown:'提交结果待核实', manual:'需人工处理', skipped:'已跳过',
};

export interface WorkflowTask {
  id: string;
  kind: 'single' | 'batch';
  shop: string;
  status: 'draft' | 'running' | 'paused' | 'done';
  epoch: string;
  sourceTab: number;
  windowId: number;
  /** Independent of the user's queue pause and any shop verification hold. */
  minimizedAt?: number;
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
  return task.status === 'running' && task.direct === true && item.status === 'verifying' && !item.manualEditor;
}

export function isBusy(item: WorkItem) {
  return ['scanning','editing','filling','verifying','submitting'].includes(item.status);
}

export function canRetry(item: WorkItem): boolean {
  if (item.status !== 'manual' || item.manualEditor || item.skippedByUser) return false;
  return !item.fillClaimed || Boolean(item.uploadFailed && item.tabId != null && item.before?.length);
}

/** Keep using a live draft after an interrupted upload, especially after a slot was freed. */
export function holdsProduct(item: WorkItem) {
  return item.tabId != null && (item.status === 'review' || item.status === 'unknown' ||
    (item.status === 'manual' && (item.manualEditor === true || item.fillClaimed === true)));
}
