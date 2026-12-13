import { canRetry, identifyProduct, isBusy, itemStatusLabels, preparationLabels, type WorkItem, type WorkflowTask } from '../background/workflow-state';

export const WORKFLOW_KEY = 'main-image-workflows-v1';
export const LIST_PATH = '/ait/cn_pop/itemManagement/pop_product_manage';

export function isSellerList(url: URL) {
  return url.origin === 'https://csp.aliexpress.com' && url.pathname.replace(/\/$/, '') === LIST_PATH;
}

export function taskForPanel(tasks: WorkflowTask[], sender: chrome.runtime.MessageSender, epoch: string) {
  const tabId = sender.tab?.id;
  if (tabId == null || sender.frameId !== 0) return;
  const url = new URL(sender.url || 'about:blank');
  const product = identifyProduct(url.href);
  const editor = url.href.split('?')[0] === chrome.runtime.getURL('editor/index.html');
  return tasks.reverse().find(task => {
    if (task.epoch !== epoch || task.status === 'draft') return false;
    if (isSellerList(url)) return task.kind === 'batch' && task.sourceTab === tabId &&
      url.searchParams.getAll('channelId').every(id => id === task.shop);
    if (product) return task.items.some(item => item.tabId === tabId &&
      item.channelId === product.channelId && item.productId === product.productId);
    return editor && task.items.some(item => item.editorTabId === tabId &&
      item.sessionId === url.searchParams.get('session'));
  });
}

function stageText(item: WorkItem) {
  if (item.status !== 'editing') return itemStatusLabels[item.status];
  if (item.preparation) return preparationLabels[item.preparation];
  if (item.timings?.compose != null) return '检查图层';
  if (item.templateKey || item.timings?.cutout != null) return '生成主图';
  return item.editorTabId == null ? '下载原图' : '抠图';
}

export function panelView(task: WorkflowTask) {
  const items = task.items.filter(item => item.status !== 'skipped' || item.skippedByUser);
  const current = items.find(isBusy);
  const failures = items.filter(item => item.status === 'manual' || item.status === 'unknown');
  const queued = items.filter(item => item.status === 'queued');
  return {
    id:task.id, status:task.status, direct:task.direct, total:items.length,
    done:items.length - queued.length - Number(Boolean(current)),
    review:items.filter(item => item.status === 'review').length,
    submitted:items.filter(item => item.status === 'submitted').length,
    unconfirmed:items.filter(item => item.status === 'unknown').length,
    skipped:items.filter(item => item.status === 'skipped').length,
    queued:queued.length,
    minimizedAt:task.minimizedAt,
    pauseReason:task.status === 'paused' ? current?.detail || queued.find(item => item.detail)?.detail :
      task.minimizedAt != null ? '商品窗口已最小化，恢复窗口后自动继续。' : undefined,
    current:current && {
      productId:current.productId, sessionId:current.sessionId, stage:stageText(current),
      template:current.templateName, started:current.started, progressAt:current.progressAt ?? current.started,
      limit:current.status === 'scanning' ? 30 : current.status === 'editing' ? 90 : 60,
      needsCheck:current.fillClaimed || current.status === 'submitting',
    },
    failures:failures.map(item => ({
      productId:item.productId, sessionId:item.sessionId,
      detail:item.status === 'unknown' ? '提交结果待核实，请勿重复提交' : item.detail || itemStatusLabels[item.status],
      retryable:canRetry(item), hasTab:item.tabId != null,
    })),
  };
}

export type PanelView = ReturnType<typeof panelView>;
