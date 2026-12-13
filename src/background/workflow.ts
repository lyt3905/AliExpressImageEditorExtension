import { readRejectedPage } from '../content/rejected-list';
import { productAction } from '../content/product-actions';
import { closeSubmittedTabs, isReceiptTab, isReceiptUrl, onReceiptPage, recoverReceipts, waitForReceipt } from './submission-receipt';
import { createSessionId, readSessionMeta } from './session-manager';
import { loadSettings } from '../services/settings';
import {isWhiteCollage} from '../shared/template-keys';
import {planTemplate, saveVerifiedRound} from './template-history';
import { recordFill } from '../services/fill-log';
import { recordActivity, type ActivityEntry } from '../services/activity-log';
import { AppError, ErrorCode } from '../shared/errors';
import { canRetry, itemStatusLabels, preparationLabels, stageLabels, type PreparationPhase } from './workflow-state';
import { isSellerList, panelView, taskForPanel, WORKFLOW_KEY as KEY } from '../shared/workflow-panel';
import { holdsProduct, identifyProduct, isBusy, startBatch, submissionAllowed, type WorkItem, type WorkflowTask, type WorkflowStage } from './workflow-state';

type Tasks = Record<string, WorkflowTask>;
const EPOCH = KEY + '-browser';
const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);
const finish = (task: WorkflowTask) => {
  if (task.status !== 'draft' && !task.items.some(i => i.status === 'queued' || isBusy(i))) task.status = 'done';
};
const need = (condition: unknown, message: string) => { if (!condition) throw Error(message); };

function logTransitions(before: Tasks, after: Tasks) {
  const events: Omit<ActivityEntry, 'at'>[] = [];
  for (const task of Object.values(after)) {
    const previous = before[task.id];
    const name = task.kind === 'batch' ? '批量换图' : '单品换图';
    if (task.status === 'running' && previous?.minimizedAt !== task.minimizedAt) {
      events.push({level:'info',message:name + (task.minimizedAt != null
        ? ' · 窗口已最小化，自动暂停' : ' · 窗口已恢复，自动继续')});
    }
    if (!previous) {
      const count = task.items.filter(item => item.status === 'queued').length;
      events.push({level:'info', message:`${name}任务已创建，${count} 个商品等待处理`});
    } else if (previous.status !== task.status) {
      const states = {draft:'待选择', running:'处理中', paused:'已暂停', done:'已结束'};
      events.push({level:task.status === 'paused' ? 'warning' : 'info', message:name + ' · ' + states[task.status]});
    }
    // A task keeps its original item order for its lifetime.
    task.items.forEach((item, index) => {
      if (item.status === 'editing' && item.preparation && previous?.items[index]?.preparation !== item.preparation) {
        events.push({level:'info', message:`商品 ${item.productId} · ${preparationLabels[item.preparation]}`});
      }
      if (!previous || previous.items[index]?.status === item.status) return;
      const attention = item.status === 'manual' || item.status === 'unknown';
      events.push({level:attention ? 'warning' : 'info', message:
        `商品 ${item.productId} · ${itemStatusLabels[item.status]}${attention ? '（详见「主图换图」）' : ''}`});
    });
  }
  return recordActivity(...events);
}

export function registerWorkflow(scan: (tab: chrome.tabs.Tab, sessionId: string) => Promise<number | void>) {
  const worker = crypto.randomUUID();
  let serial: Promise<unknown> = Promise.resolve();
  let loaded: Tasks | undefined;
  let epoch = '';
  // Only synchronous state transitions live inside this lock. Browser operations
  // run outside it so a long upload cannot hide progress or block a pause.
  function access<T>(fn: (tasks: Tasks) => T, write = true): Promise<T> {
    const run = serial.then(async () => {
      if (!loaded) {
        const session = await chrome.storage.session.get(EPOCH);
        epoch = session[EPOCH] || worker;
        if (!session[EPOCH]) await chrome.storage.session.set({[EPOCH]: epoch});
        const tasks: Tasks = (await chrome.storage.local.get(KEY))[KEY] ?? {};
        const recovered = await recoverReceipts(Object.values(tasks).flatMap(task => task.items));
        for (const item of recovered) {
          item.status = 'submitted';
          delete item.detail;
        }
        const recoveredTabs = recovered.map(item => ({...item}));
        const openEditors = Object.values(tasks).some(t => t.epoch === epoch && t.items.some(i => i.status === 'editing'))
          ? await chrome.tabs.query({url:chrome.runtime.getURL('editor/index.html*')}) : [];
        for (const task of Object.values(tasks)) {
          const restart = task.epoch !== epoch;
          for (const item of task.items) {
            if (!restart && item.status === 'editing') {
              const editor = openEditors.find(tab => tab.url && new URL(tab.url).searchParams.get('session') === item.sessionId &&
                tab.url.startsWith(chrome.runtime.getURL('editor/index.html?')));
              if (editor?.id != null) item.editorTabId = editor.id;
              else { item.status = 'manual'; item.detail = '未找到生成主图的会话，请核对商品状态。'; }
            }
            if (restart || (isBusy(item) && item.status !== 'editing' && item.worker !== worker)) {
              if (item.status === 'submitting') {
                item.status = 'unknown'; item.detail = '提交过程中断，请到平台核对结果。';
              } else if (isBusy(item) || (restart && item.status === 'review')) {
                item.status = 'manual'; item.detail = '运行已中断，请核对商品页的实际状态。';
              }
              if (restart) { delete item.tabId; delete item.documentId; }
            }
          }
          if (restart) {
            task.sourceTab = -1; delete task.panelTab; task.direct = false;
            for (const item of task.items) if (item.status === 'queued') {
              item.status = 'skipped'; item.detail = '浏览器已重启，请从当前页新建任务。';
            }
            task.status = 'done';
          }
          finish(task);
        }
        await chrome.storage.local.set({[KEY]: tasks});
        loaded = tasks;
        for (const item of recoveredTabs) void closeSubmittedTabs(item);
        if (recovered.length) await recordActivity(...recovered.map(item => ({
          level:'info' as const, message:`商品 ${item.productId} · 已从速卖通成功页核实提交`,
        })));
      }
      const tasks = write ? structuredClone(loaded) : loaded;
      const result = fn(tasks);
      if (write) {
        const before = loaded;
        for (const task of Object.values(tasks)) {
          const active = task.items.find(isBusy);
          if (task.status === 'done') delete task.minimizedAt;
          if (!active) continue;
          const prior = before[task.id]?.items.find(item => item.sessionId === active.sessionId);
          if (prior?.status !== active.status || prior.editorTabId !== active.editorTabId ||
              prior.templateKey !== active.templateKey) active.progressAt = Date.now();
        }
        await chrome.storage.local.set({[KEY]: tasks});
        loaded = tasks;
        await logTransitions(before, tasks);
      }
      return structuredClone(result);
    });
    serial = run.catch(() => undefined);
    return run;
  }
  function bySession(tasks: Tasks, sessionId: string) {
    for (const task of Object.values(tasks)) {
      const item = task.items.find(i => i.sessionId === sessionId);
      if (item) return {task, item};
    }
    throw Error('换图任务已过期');
  }
  async function recordTiming(sessionId: string, stage: WorkflowStage, durationMs: number) {
    need(['download','cutout','compose','fill'].includes(stage) && Number.isFinite(durationMs) && durationMs >= 0,'无效的阶段耗时');
    const productId = await access(tasks => {
      const {item} = bySession(tasks,sessionId);
      item.timings ??= {};
      item.timings[stage] = Math.round(durationMs);
      item.progressAt = Date.now();
      return item.productId;
    });
    await recordActivity({level:'info', message:`商品 ${productId} · ${stageLabels[stage]}用时 ${(durationMs / 1000).toFixed(1)} 秒`});
  }
  async function list(tabId: number) {
    const [frame] = await chrome.scripting.executeScript({target:{tabId},func:readRejectedPage});
    if (!frame?.result?.ok) throw Error(frame?.result?.error || '请选择商品管理的「审核不通过」页签。');
    return frame.result;
  }
  const shopPause = '店铺核验暂停：';
  async function checkShop(task: WorkflowTask) {
    if (task.kind !== 'batch') return;
    const stopped = (reason: string) => Error(shopPause + reason);
    const source = await chrome.tabs.get(task.sourceTab).catch(() => null);
    if (!source?.url) throw stopped('找不到原商品列表，请在原店铺列表点击扩展图标后继续。');
    for (const address of [source.url,source.pendingUrl].filter((value): value is string => Boolean(value))) {
      const url = new URL(address);
      if (/login|passport|signin/i.test(url.hostname + url.pathname)) throw stopped('登录已失效，请完成登录。');
      if (url.origin !== 'https://csp.aliexpress.com' || url.pathname.replace(/\/$/,'') !== '/ait/cn_pop/itemManagement/pop_product_manage')
        throw stopped('原列表已离开商品管理页，请恢复原店铺后继续。');
      if (url.searchParams.getAll('channelId').some(id => id !== task.shop))
        throw stopped('原列表已切换店铺，请恢复原店铺后继续。');
    }
    let live;
    try {
      [live] = await chrome.scripting.executeScript({target:{tabId:task.sourceTab},func:readRejectedPage,args:[true]});
    } catch {
      throw stopped('暂时无法读取原列表，请确认页面加载完成后继续。');
    }
    if (!live?.result?.ok) throw stopped(live?.result?.error || '暂时无法读取原列表，请核对后继续。');
    if (live.result.shop !== task.shop) throw stopped('原列表已切换店铺，请恢复原店铺后继续。');
  }

  async function act(item: WorkItem, action: Parameters<typeof productAction>[0], images = item.before ?? []) {
    if (item.tabId == null) throw Error('商品编辑页已关闭');
    const target = item.documentId ? {tabId:item.tabId,documentIds:[item.documentId]} : {tabId:item.tabId};
    const [frame] = await chrome.scripting.executeScript({target, func: productAction,
      args:[action,item.productId,item.channelId,images,action === 'snapshot' ? '' : item.sessionId!]});
    if (!frame?.result?.ok) throw Error(frame?.result?.error || '商品页没有返回核验结果');
    return {result:frame.result, documentId:frame.documentId};
  }
  async function fail(sessionId: string, e: unknown) {
    const detail = messageOf(e);
    const id = await access(tasks => {
      const task = Object.values(tasks).find(t => t.items.some(i => i.sessionId === sessionId));
      if (!task) return;
      const item = task.items.find(i => i.sessionId === sessionId)!;
      if (!isBusy(item)) return task.id;
      if (item.status === 'filling' && item.fillClaimed) item.uploadFailed = true;
      const shopBlocked = detail.includes(shopPause);
      const pause = shopBlocked || /登录|人机验证|切换|原列表/.test(detail);
      if (shopBlocked && !item.fillClaimed && (item.status === 'editing' || item.status === 'filling')) {
        item.status = 'editing';
      } else if (pause && !item.fillClaimed && ['scanning','editing'].includes(item.status)) {
        item.status = 'queued';
        delete item.sessionId;
        delete item.documentId;
        delete item.editorTabId;
      } else item.status = item.status === 'submitting' ? 'unknown' : 'manual';
      item.detail = detail;
      if (pause) task.status = 'paused';
      finish(task);
      return task.id;
    });
    if (id) void pump(id);
  }
  // Window state and explicit pauses have independent lifetimes. Never hold
  // the storage lock while waiting for a window or a browser operation.
  const monitored = (t:WorkflowTask) => t.status === 'running' ||
    (t.status === 'paused' && (t.minimizedAt != null || t.items.some(isBusy)));
  async function syncWindow(windowId:number) {
    const win = await chrome.windows.get(windowId).catch(() => null);
    if (!win) return true; // Stop new actions while tab removal is being processed.
    const minimized = win.state === 'minimized';
    const changed = (t:WorkflowTask) => monitored(t) && t.windowId === windowId &&
      (t.minimizedAt != null) !== minimized;
    if (await access(tasks => Object.values(tasks).some(changed),false)) {
      const resume = await access(tasks => {
        const resume:string[] = [];
        const now = Date.now();
        for (const task of Object.values(tasks).filter(changed)) {
          if (minimized) { task.minimizedAt = now; continue; }
          const since = task.minimizedAt!;
          delete task.minimizedAt;
          const current = task.items.find(isBusy);
          if (current) {
            // Only exclude the part of this stage spent minimized.
            if (current.started != null) current.started += now - Math.max(since,current.started);
            if (current.progressAt != null) current.progressAt += now - Math.max(since,current.progressAt);
          } else if (task.status === 'running') resume.push(task.id);
        }
        return resume;
      });
      for (const id of resume) void pump(id);
    }
    return minimized;
  }
  async function refreshWindows() {
    const ids = await access(tasks => [...new Set(Object.values(tasks).filter(monitored).map(t => t.windowId))],false);
    await Promise.all(ids.map(syncWindow));
  }
  const windowChanged = () => { void refreshWindows().catch(console.error); };
  chrome.windows.onBoundsChanged.addListener(windowChanged);
  chrome.windows.onFocusChanged.addListener(windowChanged);

  async function inStage(sessionId: string, status: WorkItem['status']) {
    const owner = (tasks:Tasks) => Object.values(tasks).find(task =>
      task.items.some(item => item.sessionId === sessionId && item.status === status));
    for (;;) {
      const windowId = await access(tasks => owner(tasks)?.windowId,false);
      if (windowId == null) return false;
      if (!await syncWindow(windowId)) return access(tasks => {
        const task = owner(tasks);
        return task != null && task.windowId === windowId;
      },false);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  async function prepare(task: WorkflowTask, item: WorkItem) {
    const sessionId = item.sessionId!;
    if (!await inStage(sessionId,'scanning')) return;
    await checkShop(task);
    if (!await inStage(sessionId,'scanning')) return;
    const tab = item.tabId == null
      ? await chrome.tabs.create({url:item.url,windowId:task.windowId,active:true})
      : await chrome.tabs.get(item.tabId);
    if (tab.id == null) throw Error('无法打开商品编辑页');
    const tabId = tab.id;
    await access(tasks => {
      const row = bySession(tasks,sessionId).item;
      need(row.status === 'scanning','商品任务已中断');
      row.tabId = tabId;
    });
    let end = Date.now() + 35_000;
    let last = '商品图片加载超时';
    for (;;) {
      const checking = Date.now();
      if (!await inStage(sessionId,'scanning')) return;
      end += Date.now() - checking;
      if (Date.now() >= end) break;
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete' && current.url && current.url !== 'about:blank') {
        const identity = identifyProduct(current.url);
        if (identity?.productId !== item.productId || identity.channelId !== item.channelId)
          throw Error('登录状态、商品或店铺已变化，请检查编辑页。');
        try {
          const snap = await act({...item,tabId},'snapshot');
          if (!snap.result.images?.length) throw Error('暂未读到商品主图');
          if (item.retryGallery && JSON.stringify(item.retryGallery) !== JSON.stringify(snap.result.images))
            throw Error('原图库已变化，已中断重试，请在商品页核对。');
          await access(tasks => {
            const row = bySession(tasks,sessionId).item;
            need(row.status === 'scanning','商品任务已中断');
            row.before = snap.result.images; row.documentId = snap.documentId;
          });
          break;
        } catch (error) {
          last = messageOf(error);
          if (/登录|人机验证|中断/.test(last)) throw error;
        }
      }
      await new Promise(resolve => setTimeout(resolve,450));
    }
    if (!await inStage(sessionId,'scanning')) return;
    const ready = await access(tasks => {
      const row = bySession(tasks,sessionId).item;
      need(row.before?.length && row.status === 'scanning',last);
      row.status = 'editing';
      return row;
    });
    const editorTabId = await scan({...tab,url:ready.url},sessionId);
    if (editorTabId != null && await inStage(sessionId,'editing'))
      await access(tasks => {bySession(tasks,sessionId).item.editorTabId = editorTabId;});
  }
  async function pump(id: string) {
    // Claim under the storage lock. A stalled browser call must not lock the next product.
    try {
      const windowId = await access(tasks => tasks[id]?.status === 'running' ? tasks[id].windowId : undefined,false);
      if (windowId == null || await syncWindow(windowId)) return;
      const next = await access(tasks => {
        const task = tasks[id];
        if (task?.status !== 'running' || task.minimizedAt != null || task.items.some(isBusy)) return;
        const item = task.items.find(i => i.status === 'queued');
        if (!item) { finish(task); return; }
        item.sessionId = 'wf-' + createSessionId();
        delete item.timings;
        delete item.preparation;
        item.worker = worker; item.started = Date.now(); item.status = 'scanning';
        return {task,item};
      });
      if (next) {
        try { await prepare(next.task,next.item); }
        catch (e) { await fail(next.item.sessionId!,e); }
      }
    } catch (e) { console.error('[AIEE] 换图队列',e); }
  }
  function reservedProducts(tasks: Tasks, shop: string, exceptId?: string) {
    const ids = new Set<string>();
    for (const task of Object.values(tasks)) {
      if (task.epoch !== epoch || task.id === exceptId || task.shop !== shop) continue;
      for (const item of task.items) {
        if (holdsProduct(item) || (['running','paused'].includes(task.status) && (isBusy(item) || item.status === 'queued')))
          ids.add(item.productId);
      }
    }
    return ids;
  }
  async function click(tab: chrome.tabs.Tab) {
    if (!tab.url || tab.id == null) throw new AppError(ErrorCode.NO_ACTIVE_TAB,'请打开商品编辑页或审核不通过列表。');
    const sourceTab = tab.id;
    const single = identifyProduct(tab.url);
    const page = new URL(tab.url);
    const isList = isSellerList(page);
    if (!single && !isList) throw new AppError(ErrorCode.UNSUPPORTED_PAGE,'请在卖家商品编辑页或「商品管理 → 审核不通过」点击插件。');
    function existing(tasks: Tasks) {
      return Object.values(tasks).find(task => {
        if (task.epoch !== epoch) return false;
        if (isList) return task.kind === 'batch' && task.sourceTab === sourceTab && task.status !== 'done';
        return single && task.items.some(item => item.productId === single.productId && item.channelId === single.channelId &&
          (holdsProduct(item) || (task.status !== 'draft' && (isBusy(item) || item.status === 'queued'))));
      });
    }
    const active = await access(existing,false);
    if (active && !(isList && active.status === 'draft')) {
      if (isList) {
        if (active.status === 'paused') throw Error('当前批次已暂停，可在扩展设置的「主图换图」中继续。');
        void pump(active.id);
      }
      else {
        const held = active.items.find(item => item.productId === single?.productId && item.channelId === single?.channelId);
        if (held?.tabId != null && held.tabId !== sourceTab) {
          const target = await chrome.tabs.get(held.tabId).catch(() => null);
          const product = identifyProduct(target?.url);
          if (product?.productId === held.productId && product.channelId === held.channelId)
            await chrome.tabs.update(held.tabId,{active:true});
        }
      }
      await recordActivity({level:'info', message:isList ? '当前列表已有批量换图任务' : '该商品已有换图任务，详见「主图换图」'});
      return;
    }
    const rows = single ? {shop:single.channelId,items:[{...single,url:tab.url,title:tab.title || '',reason:''}]} : await list(sourceTab);
    need(rows.items.length,'本页没有可编辑的审核不通过商品。');
    const settings = await loadSettings();
    const direct = single ? settings.singleDirectSubmit : settings.directSubmit;
    const task = await access(tasks => {
      // Toolbar double-clicks can finish reading the same list at the same time.
      const previous = existing(tasks);
      if (previous) {
        if (isList && previous.status === 'draft') {
          previous.status = 'done';
          for (const i of previous.items) { i.status = 'skipped'; i.detail = '已重新读取当前页'; }
        } else return previous;
      }
      if (isList) {
        const paused = Object.values(tasks).find(t => t.epoch === epoch && t.kind === 'batch' && t.status === 'paused' &&
          t.sourceTab === -1 && t.shop === rows.shop);
        if (paused) { paused.sourceTab = sourceTab; paused.windowId = tab.windowId; return paused; }
      }
      const id = crypto.randomUUID();
      const created: WorkflowTask = {id,epoch,kind:single?'single':'batch',status:single?'running':'draft',sourceTab,
        windowId:tab.windowId,shop:rows.shop,direct,items:rows.items.map(row => ({...row,status:'queued',tabId:single?sourceTab:undefined}))};
      if (isList) {
        const reserved = reservedProducts(tasks, rows.shop);
        const checked = new Set('selectedIds' in rows ? rows.selectedIds : []);
        const selected = rows.items.map(i=>i.productId).filter(id => (!checked.size || checked.has(id)) && !reserved.has(id));
        need(selected.length,'本页所选商品均已有换图任务或待核实的编辑页。');
        startBatch(created,selected,direct);
        for (const item of created.items) if (reserved.has(item.productId)) item.detail = '已有换图任务或待核实的编辑页';
      }
      tasks[id] = created;
      // Keep active jobs and recent results; completed history can contain many image URLs.
      const old = Object.values(tasks).filter(t => t.status === 'done' && !t.items.some(holdsProduct)).slice(0,-25);
      for (const t of old) delete tasks[t.id];
      return created;
    });
    if (task.status === 'paused') throw Error('原批次已暂停，可在扩展设置的「主图换图」中继续。');
    if (task.status === 'running') void pump(task.id);
  }
  async function claimFill(sessionId: string, senderTabId?: number, manualFill = false) {
    if (!sessionId.startsWith('wf-')) return undefined;
    const pair = await access(tasks => bySession(tasks,sessionId),false);
    need(pair.item.editorTabId == null || pair.item.editorTabId === senderTabId,'仅原编辑器可以回填本会话');
    if (!manualFill) need(await inStage(sessionId,'filling'),'该任务已尝试回填或已中断');
    await checkShop(pair.task);
    if (manualFill) {
      need(pair.item.manualEditor && !pair.item.fillClaimed,'请先核对商品页的回填状态');
      const snap = await act(pair.item,'snapshot');
      need(JSON.stringify(snap.result.images) === JSON.stringify(pair.item.before),'图库已变化，请在商品页手动上传');
    }
    return access(tasks => {
      const {item} = bySession(tasks,sessionId);
      const manual = item.status === 'manual' && item.manualEditor;
      need((manualFill ? manual : item.status === 'filling') && !item.fillClaimed && item.before?.length,
        '该任务已尝试回填或原图库无法核实，请导出图片后在商品页手动上传。');
      item.fillClaimed = true;
      return {productId:item.productId,channelId:item.channelId,before:item.before!,documentId:item.documentId};
    });
  }
  // Interrupted before template selection: the saved cutouts can still produce
  // artwork, even if the original seller tab no longer exists.
  function canRecoverLayout(item: WorkItem) {
    return item.status === 'manual' && (item.manualEditor || item.detail === '未知的编辑器请求') &&
      !item.fillClaimed && !item.appliedTemplate && !!item.before?.length;
  }
  async function selectTemplate(sessionId: string, count?: number, collageInsufficient?: boolean, catalog?: Msg['catalog']) {
    const {item, legacyTask} = await access(tasks => {
      const {item} = bySession(tasks,sessionId);
      // Older verified tasks may outlive the capped, product-code-grouped fill log.
      const legacyTask = Object.values(tasks).some(task => task.items.some(other =>
        other.sessionId !== sessionId && other.channelId === item.channelId && other.productId === item.productId &&
        !other.templateKey && ['review','submitted','unknown'].includes(other.status)));
      return {item, legacyTask};
    },false);
    need((item.status === 'editing' || canRecoverLayout(item)) && item.before?.[0],'未找到本轮商品首图');
    const catalogKeys = catalog?.map(entry => entry.key);
    const decision = await planTemplate(item, count ?? 0, legacyTask, catalogKeys);
    return access(tasks => {
      const row = bySession(tasks,sessionId).item;
      const unavailable = row.templateKey && catalogKeys && !catalogKeys.includes(row.templateKey);
      if (canRecoverLayout(row)) {
        const key = collageInsufficient || unavailable ? decision.key : row.templateKey ?? decision.key;
        return key && decision.key ? {ok:true, templateKey:key, layoutOnly:true} : {ok:false,error:decision.error};
      }
      need(row.status === 'editing','商品任务已中断');
      const fallback = isWhiteCollage(row.templateKey) && collageInsufficient === true && count === 1;
      if (!row.templateKey || fallback || unavailable) {
        row.templateHistoryState = decision.state;
        row.templateKey = decision.key;
        row.previousTemplateSession = decision.previousSession;
      } else if (row.previousTemplateSession !== decision.previousSession) {
        return {ok:false,error:'排版期间本商品历史已变化，请人工核实'};
      }
      row.templateName = catalog?.find(entry => entry.key === row.templateKey)?.name;
      return row.templateKey ? {ok:true, templateKey:row.templateKey} : {ok:false,error:decision.error};
    });
  }
  async function editorMessage(type: string, sessionId: string, templateId?: string, templateVersion?: string) {
    const {task,item} = await access(tasks => bySession(tasks,sessionId),false);
    if (type === 'workflow-before-fill') {
      need(await inStage(sessionId,'editing'),'该商品已启动回填或已中断');
      await checkShop(task);
      if (task.status === 'paused' && item.detail?.includes(shopPause)) throw Error(item.detail);
      const snapshot = await act(item,'snapshot').catch(error => {
        if (/登录|人机验证/.test(messageOf(error))) throw Error(shopPause + messageOf(error));
        throw error;
      });
      need(JSON.stringify(snapshot.result.images) === JSON.stringify(item.before),'生成主图期间商品图库已变化');
      await access(tasks => {
        const row = bySession(tasks,sessionId).item;
        need(row.status === 'editing','该商品已启动回填');
        need(!!templateId && !!templateVersion && row.templateKey === templateId + '@' + templateVersion,
          '成品实际模板与本轮选定的版式不一致');
        row.appliedTemplate = {id:templateId!,version:templateVersion!};
        delete row.detail;
        row.status = 'filling'; row.worker = worker;
      });
      return;
    }
    need(type === 'workflow-filled','未知的编辑器请求');
    await access(tasks => {
      const row = bySession(tasks,sessionId).item;
      need(row.status === 'filling' && row.fillClaimed,'回填结果已处理或未获得授权');
      row.status = 'verifying';
    });
    const stillVerifying = () => inStage(sessionId,'verifying');
    try {
      if (!await stillVerifying()) return;
      await checkShop(task);
      if (!await stillVerifying()) return;
      const verified = await act(item,'verify');
      const images = verified.result.images;
      need(images?.length,'无法核实首位图片');
      need(item.appliedTemplate && item.before?.[0],'缺少成品实际版式记录');
      await saveVerifiedRound(item,{sessionId,templateId:item.appliedTemplate!.id,templateVersion:item.appliedTemplate!.version,
        priorImage:item.before![0], verifiedImage:images![0], verifiedAt:Date.now()},item.previousTemplateSession);
      try {
        const meta = await readSessionMeta(sessionId);
        if (meta) await recordFill({productCode:meta.productCode,title:meta.productTitle || item.title,url:item.url,status:'success'});
      } catch (e) { console.warn('[AIEE] 无法记录换图历史',e); }
      if (!await stillVerifying()) return;
      // The generator opens in the foreground. Bring its own product back for the
      // drawer's animation and hit testing, without switching an unrelated active tab.
      if (item.editorTabId != null && item.tabId != null) {
        const editor = await chrome.tabs.get(item.editorTabId).catch(() => null);
        if (editor?.active && editor.url?.startsWith(chrome.runtime.getURL('editor/index.html?')) &&
            new URL(editor.url).searchParams.get('session') === sessionId) {
          await chrome.tabs.update(item.tabId,{active:true});
        }
      }
      if (!await stillVerifying()) return;
      await act(item,'customs',images);
      if (!await stillVerifying()) return;
      await checkShop(task);
      if (!await stillVerifying()) return;
      const submit = await access(tasks => {
        const pair = bySession(tasks,sessionId);
        need(pair.item.status === 'verifying','任务已中断');
        const allowed = submissionAllowed(pair.task,pair.item);
        pair.item.status = allowed ? 'submitting' : 'review';
        if (!allowed) finish(pair.task);
        return allowed;
      });
      if (submit) {
        const receipt = await act(item,'submit',images).then(
          ({result}) => ({submitted:result.submitted,inlineReceipt:true}),
          async error => {
            if (!await waitForReceipt(item)) throw error;
            return {submitted:true,inlineReceipt:false};
          },
        );
        need(receipt.submitted,'平台提交回执待核实');
        await access(tasks => {
          const pair = bySession(tasks,sessionId);
          need(pair.item.status === 'submitting','该商品已转为人工核对');
          pair.item.status = 'submitted'; finish(pair.task);
        });
        return {submitted:true,inlineReceipt:receipt.inlineReceipt} as const;
      }
    } catch (error) { await fail(sessionId,error); throw error; }
    finally { void pump(task.id); }
  }
  type Msg = {action?:string;phase?:PreparationPhase;stage?:WorkflowStage; durationMs?:number;materialCount?:number;collageInsufficient?:boolean;
    catalog?:Array<{key:string;name:string}>;templateId?:string;templateVersion?:string;type:string; id:string;sessionId:string;productId:string;expectedDirect?:boolean;selected?:string[];error?:string};
  async function command(m: Msg,sender: chrome.runtime.MessageSender) {
    const url = new URL(sender.url || 'about:blank');
    if (m.type === 'workflow-product-ready') {
      const {item} = await access(tasks => bySession(tasks,m.sessionId),false);
      const product = identifyProduct(sender.url);
      need(sender.frameId === 0 && item.tabId != null && sender.tab?.id === item.tabId &&
        sender.documentId === item.documentId && product?.productId === item.productId &&
        product?.channelId === item.channelId,'原商品页已变化');
      const stage = m.action === 'submit' ? 'submitting' : 'verifying';
      need(await inStage(m.sessionId,stage),'商品任务已中断');
      return {ok:true};
    }
    if (m.type === 'workflow-panel') {
      const task = await access(tasks => taskForPanel(Object.values(tasks),sender,epoch),false);
      if (m.action === 'read') return {ok:true, panel:task && panelView(task)};
      if (!task || task.id !== m.id) throw Error('当前页面的任务已变化，请重新查看');
      if (m.action === 'details') {
        await chrome.tabs.create({url:chrome.runtime.getURL('options/index.html?id=' + encodeURIComponent(task.id))});
        return {ok:true};
      }
      need(['skip','retry','pause','resume','focus'].includes(m.action ?? ''),'无效的任务操作');
      await control({...m,type:'workflow-' + m.action},task);
      return {ok:true};
    }
    const editor = chrome.runtime.getURL('editor/index.html');
    if (url.href.split('?')[0] === editor) {
      const manualLayout = m.type === 'workflow-template' && url.searchParams.get('manual') === '1';
      need((url.searchParams.get('workflow') === '1' || manualLayout) && url.searchParams.get('session') === m.sessionId && Boolean(m.sessionId),'编辑器会话不匹配');
      const item = await access(tasks => bySession(tasks,m.sessionId).item,false);
      const source = item.editorTabId;
      need(source == null || source === sender.tab?.id,'请使用任务打开的原编辑器');
      if (manualLayout) need(item.manualEditor,'当前任务尚未切换到手动编辑');
      if (m.type === 'workflow-preparation') {
        const phase = m.phase;
        if (typeof phase !== 'string' || !Object.hasOwn(preparationLabels, phase)) throw Error('未知的准备阶段');
        await access(tasks => {
          const {item} = bySession(tasks,m.sessionId);
          if (item.status !== 'editing' || item.preparation === phase) return;
          item.preparation = phase;
          item.progressAt = Date.now();
        });
        return {ok:true};
      }
      if (m.type === 'workflow-timing') {
        await recordTiming(m.sessionId,m.stage!,m.durationMs!);
        return {ok:true};
      }
      if (m.type === 'workflow-template') return selectTemplate(m.sessionId,m.materialCount,m.collageInsufficient,m.catalog);
      if (m.type === 'workflow-paste-manual' || m.type === 'workflow-open-manual') {
        const paste = m.type === 'workflow-paste-manual';
        const taskId = await access(tasks => {
          const {item,task} = bySession(tasks,m.sessionId);
          if (paste) need(!item.fillClaimed && (item.status === 'editing' || item.status === 'manual'),
            '当前商品已进入回填或提交阶段，无法粘贴到本次成品。');
          need(['editing','manual','filling','verifying','review'].includes(item.status),
            '提交已发出或任务已结束，请核对商品状态');
          item.status = 'manual';
          item.manualEditor = true;
          item.detail = item.fillClaimed ? '已切换至手动编辑，回填已开始，请检查商品页。' : '已切换至手动编辑，请手动回填。';
          finish(task);
          return task.id;
        });
        void pump(taskId);
        return {ok:true};
      }
      if (m.type === 'workflow-error') await fail(m.sessionId,m.error || '编辑器处理失败');
      else {
        const result = await editorMessage(m.type,m.sessionId,m.templateId,m.templateVersion);
        if (result?.submitted) return {ok:true,...result};
      }
      return {ok:true};
    }
    need(url.href.split('?')[0] === chrome.runtime.getURL('options/index.html'),'请从扩展设置操作');
    const pinned = url.searchParams.get('id');
    if (m.type === 'workflow-latest' && !pinned) {
      const task = await access(tasks => Object.values(tasks).filter(t =>
        sender.tab?.windowId == null || t.windowId === sender.tab.windowId).at(-1),false);
      return {ok:true,task};
    }
    need(!pinned || pinned === m.id,'任务编号已变化');
    // Options only. Reconcile the precise attempts the seller checked,
    // without re-opening a page or entering the queue.
    if (m.type === 'workflow-confirm-receipts') {
      const task = await access(tasks => {
        const current = tasks[m.id];
        const ids = new Set(m.selected);
        if (current?.status !== 'done' || !ids.size) throw Error('请核对已结束的任务');
        const rows = current.items.filter(item => item.sessionId && ids.has(item.sessionId));
        need(rows.length === ids.size && rows.every(item => item.status === 'unknown' &&
          item.fillClaimed && !item.skippedByUser),'待核实商品已变化，请重新核对');
        for (const row of rows) {
          row.status = 'submitted';
          row.detail = '已人工核对平台提交结果';
        }
        return current;
      });
      return {ok:true,task};
    }
    const task = await access(tasks => {
      const task = tasks[m.id]; need(task,'未找到任务');
      return task;
    },false);
    return control(m,task);
  }
  async function control(m: Msg, task: WorkflowTask) {
    if (m.type === 'workflow-retry') {
      const item = task.items.find(i => i.productId === m.productId);
      if (!item || !canRetry(item) || item.sessionId !== m.sessionId) throw Error('本商品已处理或需要人工核对');
      if (item.fillClaimed) {
        const snapshot = await act(item,'snapshot');
        need(JSON.stringify(snapshot.result.images) === JSON.stringify(item.before),'原图库已变化，请先在商品页核实上传结果');
      }
    }
    if (m.type === 'workflow-focus') {
      const item = task.items.find(i => i.productId === m.productId);
      const live = item?.tabId != null ? await chrome.tabs.get(item.tabId) : undefined;
      const target = identifyProduct(live?.url);
      need(live?.id != null && item && (isReceiptTab(live,item) ||
        (target?.productId === item.productId && target.channelId === item.channelId)),'原商品编辑页已关闭或切换');
      await chrome.tabs.update(live!.id!,{active:true});
    } else if (m.type === 'workflow-start' || m.type === 'workflow-resume') {
      await checkShop(task);
      if (m.type === 'workflow-start') {
        const live = await list(task.sourceTab);
        need(live.shop === task.shop && JSON.stringify(live.items.map(i => i.productId)) === JSON.stringify(task.items.map(i=>i.productId)),
          '当前页商品已变化，请重新读取本页。');
      }
    }
    const direct = m.type === 'workflow-start' && (await loadSettings()).directSubmit;
    if (!['workflow-state','workflow-focus'].includes(m.type)) await access(tasks => {
      const task = tasks[m.id];
      switch (m.type) {
        case 'workflow-skip': {
          const item = task.items.find(i => i.productId === m.productId);
          if (!item || !isBusy(item) || !m.sessionId || item.sessionId !== m.sessionId)
            throw Error('当前商品已变化，请重新查看进度');
          item.skippedByUser = true;
          if (item.status === 'submitting') {
            item.status = 'unknown';
            item.detail = '已跳过等待，提交已发出，请核实平台结果。';
          } else if (item.fillClaimed) {
            item.status = 'manual';
            item.detail = '已跳过后续操作，图片可能已上传，请核对商品页。';
          } else {
            item.status = 'skipped';
            item.detail = '已手动跳过';
          }
          finish(task);
          break;
        }
        case 'workflow-retry': {
          const index = task.items.findIndex(i => i.productId === m.productId);
          const item = task.items[index];
          need(task.epoch === epoch && item && canRetry(item) && item.sessionId === m.sessionId,
            '该商品已重试或任务已过期');
          need(!reservedProducts(tasks,task.shop,task.id).has(item.productId),'商品已有换图任务或待核对的编辑页');
          const {productId,channelId,url,title,reason,tabId} = item;
          task.items[index] = {productId,channelId,url,title,reason,tabId,status:'queued',
            retryGallery:item.fillClaimed ? item.before : item.retryGallery};
          if (task.status === 'done') task.status = 'running';
          break;
        }
        case 'workflow-start': {
          const reserved = reservedProducts(tasks,task.shop,task.id);
          need(!m.selected?.some(id=>reserved.has(id)),'所选商品已有换图任务或待核实的编辑页。请先核对现有编辑页，或取消勾选该商品。');
          need(m.expectedDirect === undefined || m.expectedDirect === direct,'换图设置已在其他页面更改，请重新读取设置后开始。');
          startBatch(task,m.selected,direct); break;
        }
        case 'workflow-pause': need(task.status === 'running','当前任务无法暂停'); task.status = 'paused'; break;
        case 'workflow-resume': need(task.status === 'paused','当前任务无法继续'); task.status = 'running'; finish(task); break;
        default: throw Error('未知任务操作');
      }
    });
    if (m.type === 'workflow-resume') {
      const draft = task.items.find(i => i.status === 'editing' && !i.fillClaimed && i.detail?.includes(shopPause));
      if (draft?.sessionId) {
        try {
          const editorTab = draft.editorTabId == null ? undefined : await chrome.tabs.get(draft.editorTabId);
          const address = new URL(editorTab?.url || 'about:blank');
          need(address.href.split('?')[0] === chrome.runtime.getURL('editor/index.html') &&
            address.searchParams.get('workflow') === '1' && address.searchParams.get('session') === draft.sessionId,
            '原生成窗口已关闭或切换，请核对该商品。');
          const reply = await chrome.runtime.sendMessage({type:'AIEE_RESUME_DRAFT',sessionId:draft.sessionId,editorTabId:draft.editorTabId});
          need(reply?.ok,reply?.error || '原编辑器未接受恢复，请核对生成窗口后继续。');
        } catch (error) {
          await access(tasks => {
            const pair = bySession(tasks,draft.sessionId!);
            if (pair.task.status === 'running' && pair.item.status === 'editing' && !pair.item.fillClaimed) {
              pair.task.status = 'paused'; pair.item.detail = shopPause + messageOf(error);
            }
          });
          throw error;
        }
      }
    }
    const current = await access(tasks => tasks[m.id],false);
    if (current.status === 'running' && !current.items.some(isBusy)) void pump(current.id);
    return {ok:true,task:current};
  }
  chrome.runtime.onMessage.addListener((m,sender,reply) => {
    if (typeof m?.type !== 'string' || !m.type.startsWith('workflow-')) return false;
    if (sender.id !== chrome.runtime.id) return false;
    void command(m as Msg,sender).then(async result => {
      if (!('submitted' in result) || !result.submitted) { reply(result); return; }
      try { reply({ok:true,submitted:true}); }
      finally {
        const row = await access(tasks => bySession(tasks,m.sessionId).item,false);
        await closeSubmittedTabs({...row,editorTabId:row.editorTabId ?? sender.tab?.id},result.inlineReceipt);
      }
    }, e => reply({ok:false,error:messageOf(e)})).catch(e => console.warn('[AIEE] 已结束的任务消息',messageOf(e)));
    return true;
  });
  function lostPage(id: number, closed: boolean, destination?:string) {
    const relevant = access(tasks => Object.values(tasks).some(t =>
      (closed && t.sourceTab === id && t.status !== 'done') ||
      t.items.some(i => (i.tabId === id || (closed && i.editorTabId === id)) && (closed || isBusy(i) || i.status === 'review'))),false);
    void relevant.then(found => found ? access(tasks => {
      const continueIds = [];
      for (const task of Object.values(tasks)) {
        if (closed && task.sourceTab === id && task.kind === 'batch') {
          task.sourceTab = -1;
          if (task.status === 'running') task.status = 'paused';
          if (task.status === 'draft') {
            for (const item of task.items) item.status = 'skipped';
            task.status = 'done';
          }
        }
        for (const item of task.items) if (closed && item.editorTabId === id && item.status === 'editing') {
          item.status = 'manual'; item.detail = '生成主图的编辑器已关闭。';
        } else if (item.tabId === id && (closed || (item.documentId && item.status !== 'submitting'))) {
          if (!closed && item.status === 'review' && isReceiptUrl(destination,item)) continue;
          if (closed) delete item.tabId;
          if (isBusy(item) || item.status === 'review') {
            item.status = item.status === 'submitting' ? 'unknown' : 'manual';
            item.detail = closed ? '原编辑页已关闭，请在平台核对商品。' : '原编辑页已刷新或离开，请核实未提交的改动。';
          }
        }
        finish(task);
        if (task.status === 'running') continueIds.push(task.id);
      }
      return continueIds;
    }) : []).then(ids => ids.forEach(id => void pump(id))).catch(console.error);
  }
  chrome.tabs.onRemoved.addListener(id => lostPage(id,true));
  chrome.tabs.onUpdated.addListener((id,change,tab) => {
    if (change.status === 'loading') lostPage(id,false,change.url || tab.pendingUrl || tab.url);
    // The seller can submit later from a review tab. A delayed platform
    // redirect can also arrive after the automatic receipt check timed out.
    if (tab.status !== 'complete' || !onReceiptPage(tab.url) ||
        !(change.status === 'complete' || change.title || change.url)) return;
    const matching = (tasks:Tasks) => Object.values(tasks).filter(task => task.epoch === epoch)
      .flatMap(task => task.items).find(item => (item.status === 'review' || item.status === 'unknown') &&
        item.fillClaimed && !item.skippedByUser && !item.manualEditor && isReceiptTab(tab,item));
    void access(tasks => !!matching(tasks),false).then(async found => {
      if (!found) return;
      const row = await access(tasks => {
        const item = matching(tasks);
        if (!item) return;
        item.status = 'submitted';
        delete item.detail;
        return item;
      });
      if (row) await closeSubmittedTabs(row);
    }).catch(console.error);
  });
  void access(tasks => Object.values(tasks).filter(t => t.status === 'running' && !t.items.some(isBusy)).map(t=>t.id),false)
    .then(ids => ids.forEach(id => void pump(id))).catch(console.error);
  return {click,claimFill,recordTiming,inStage,refreshWindows};
}
