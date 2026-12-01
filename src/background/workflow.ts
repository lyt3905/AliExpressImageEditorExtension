import { readRejectedPage } from '../content/rejected-list';
import { productAction } from '../content/product-actions';
import { createSessionId, readSessionMeta } from './session-manager';
import { recordFill } from '../services/fill-log';
import { holdsProduct, identifyProduct, isBusy, startBatch, submissionAllowed, type WorkItem, type WorkflowTask } from './workflow-state';

type Tasks = Record<string, WorkflowTask>;
const KEY = 'main-image-workflows-v1';
const EPOCH = KEY + '-browser';
const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);
const finish = (task: WorkflowTask) => {
  if (task.status !== 'draft' && !task.items.some(i => i.status === 'queued' || isBusy(i))) task.status = 'done';
};
const need = (condition: unknown, message: string) => { if (!condition) throw Error(message); };

export function registerWorkflow(scan: (tab: chrome.tabs.Tab, sessionId: string) => Promise<number | void>) {
  const worker = crypto.randomUUID();
  const pumping = new Set<string>();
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
      }
      const tasks = write ? structuredClone(loaded) : loaded;
      const result = fn(tasks);
      if (write) { await chrome.storage.local.set({[KEY]: tasks}); loaded = tasks; }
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
  async function list(tabId: number) {
    const [frame] = await chrome.scripting.executeScript({target:{tabId},func:readRejectedPage});
    if (!frame?.result?.ok) throw Error(frame?.result?.error || '请选择商品管理的「审核不通过」页签。');
    return frame.result;
  }
  async function checkShop(task: WorkflowTask) {
    if (task.kind !== 'batch') return;
    const source = await chrome.tabs.get(task.sourceTab).catch(() => null);
    const url = new URL(source?.url || 'about:blank');
    if (url.origin !== 'https://csp.aliexpress.com' || url.pathname.replace(/\/$/,'') !== '/ait/cn_pop/itemManagement/pop_product_manage')
      throw Error('店铺或原列表已切换，请恢复原店铺后继续。');
    const [live] = await chrome.scripting.executeScript({target:{tabId:task.sourceTab},func:readRejectedPage,args:[true]});
    if (!live?.result?.ok || live.result.shop !== task.items[0]?.channelId) throw Error('店铺或原列表已切换，请恢复原店铺后继续。');
  }
  async function act(item: WorkItem, action: Parameters<typeof productAction>[0], images = item.before ?? []) {
    if (item.tabId == null) throw Error('商品编辑页已关闭');
    const target = item.documentId ? {tabId:item.tabId,documentIds:[item.documentId]} : {tabId:item.tabId};
    const [frame] = await chrome.scripting.executeScript({target, func: productAction, args:[action,item.productId,item.channelId,images]});
    if (!frame?.result?.ok) throw Error(frame?.result?.error || '商品页没有返回核验结果');
    return {result:frame.result, documentId:frame.documentId};
  }
  async function fail(sessionId: string, e: unknown) {
    const detail = messageOf(e);
    const id = await access(tasks => {
      const {task,item} = bySession(tasks,sessionId);
      if (!isBusy(item)) return task.id;
      const pause = /登录|人机验证|切换|原列表/.test(detail);
      if (pause && !item.fillClaimed && ['scanning','editing'].includes(item.status)) {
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
    void pump(id);
  }
  async function prepare(task: WorkflowTask, item: WorkItem) {
    const sessionId = item.sessionId!;
    await checkShop(task);
    const tab = item.tabId == null
      ? await chrome.tabs.create({url:item.url,windowId:task.windowId,active:true})
      : await chrome.tabs.get(item.tabId);
    if (tab.id == null) throw Error('无法打开商品编辑页');
    const tabId = tab.id;
    await access(tasks => { bySession(tasks,sessionId).item.tabId = tabId; });
    const end = Date.now() + 35_000;
    let last = '商品图片加载超时';
    while (Date.now() < end) {
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete' && current.url && current.url !== 'about:blank') {
        const identity = identifyProduct(current.url);
        if (identity?.productId !== item.productId || identity.channelId !== item.channelId)
          throw Error('登录状态、商品或店铺已变化，请检查编辑页。');
        try {
          const snap = await act({...item,tabId},'snapshot');
          if (!snap.result.images?.length) throw Error('暂未读到商品主图');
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
    const ready = await access(tasks => {
      const row = bySession(tasks,sessionId).item;
      need(row.before?.length && row.status === 'scanning',last);
      row.status = 'editing';
      return row;
    });
    const editorTabId = await scan({...tab,url:ready.url},sessionId);
    if (editorTabId != null) await access(tasks => {bySession(tasks,sessionId).item.editorTabId = editorTabId;});
  }
  async function pump(id: string) {
    if (pumping.has(id)) return;
    pumping.add(id);
    try {
      const next = await access(tasks => {
        const task = tasks[id];
        if (task?.status !== 'running' || task.items.some(isBusy)) return;
        const item = task.items.find(i => i.status === 'queued');
        if (!item) { finish(task); return; }
        item.sessionId = 'wf-' + createSessionId();
        item.worker = worker; item.started = Date.now(); item.status = 'scanning';
        return {task,item};
      });
      if (next) {
        try { await prepare(next.task,next.item); }
        catch (e) { await fail(next.item.sessionId!,e); }
      }
    } catch (e) { console.error('[AIEE] 换图队列',e); }
    finally { pumping.delete(id); }
    // Editor completion may have raced the still-pending chrome.tabs.create
    // callback. Recheck after releasing the lock, even with a closed panel.
    const queued = await access(tasks => {
      const task = tasks[id];
      return task?.status === 'running' && !task.items.some(isBusy) && task.items.some(i=>i.status === 'queued');
    },false);
    if (queued) void pump(id);
  }
  async function show(task: WorkflowTask) {
    const url = chrome.runtime.getURL('workflow/index.html?id=' + task.id);
    const open = (await chrome.tabs.query({windowId:task.windowId})).find(t => t.url === url);
    const panel = open?.id != null ? await chrome.tabs.update(open.id,{active:true}) :
      await chrome.tabs.create({url,windowId:task.windowId,active:true});
    await access(tasks => {tasks[task.id].panelTab = panel.id;});
  }
  async function click(tab: chrome.tabs.Tab) {
    if (!tab.url || tab.id == null) throw Error('请打开商品编辑页或审核不通过列表。');
    const sourceTab = tab.id;
    const single = identifyProduct(tab.url);
    const page = new URL(tab.url);
    const isList = page.origin === 'https://csp.aliexpress.com' && page.pathname.replace(/\/$/,'') === '/ait/cn_pop/itemManagement/pop_product_manage';
    function existing(tasks: Tasks) {
      return Object.values(tasks).find(task => {
        if (task.epoch !== epoch) return false;
        if (isList) return task.kind === 'batch' && task.sourceTab === sourceTab && task.status !== 'done';
        return single && task.items.some(item => item.productId === single.productId && item.channelId === single.channelId &&
          (holdsProduct(item) || (task.status !== 'draft' && (isBusy(item) || item.status === 'queued'))));
      });
    }
    const active = await access(existing,false);
    if (active && !(isList && active.status === 'draft')) { await show(active); return; }
    need(single || isList,'请在卖家商品编辑页或「商品管理 → 审核不通过」点击插件。');
    const rows = single ? {shop:single.channelId,items:[{...single,url:tab.url,title:tab.title || '',reason:''}]} : await list(sourceTab);
    need(rows.items.length,'本页没有可编辑的审核不通过商品。');
    const task = await access(tasks => {
      // Toolbar double-clicks can finish reading the same list at the same time.
      const previous = existing(tasks);
      if (previous) {
        if (isList && previous.status === 'draft') {
          if (previous.shop === rows.shop && JSON.stringify(previous.items.map(i=>i.productId)) === JSON.stringify(rows.items.map(i=>i.productId))) return previous;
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
        windowId:tab.windowId,shop:rows.shop,direct:false,items:rows.items.map(row => ({...row,status:'queued',tabId:single?sourceTab:undefined}))};
      tasks[id] = created;
      // Keep active jobs and recent results; completed history can contain many image URLs.
      const old = Object.values(tasks).filter(t => t.status === 'done' && !t.items.some(holdsProduct)).slice(0,-25);
      for (const t of old) delete tasks[t.id];
      return created;
    });
    await show(task);
    if (task.status === 'running') void pump(task.id);
  }
  async function claimFill(sessionId: string, senderTabId?: number) {
    if (!sessionId.startsWith('wf-')) return undefined;
    const pair = await access(tasks => bySession(tasks,sessionId),false);
    need(pair.item.editorTabId == null || pair.item.editorTabId === senderTabId,'仅原编辑器可以回填本会话');
    await checkShop(pair.task);
    if (pair.item.manualEditor && !pair.item.fillClaimed) {
      const snap = await act(pair.item,'snapshot');
      need(JSON.stringify(snap.result.images) === JSON.stringify(pair.item.before),'图库已变化，请在商品页手动上传');
    }
    return access(tasks => {
      const {item} = bySession(tasks,sessionId);
      const manual = item.status === 'manual' && item.manualEditor;
      need((item.status === 'filling' || manual) && !item.fillClaimed && item.before?.length,
        '该任务已尝试回填或原图库无法核实，请导出图片后在商品页手动上传。');
      item.fillClaimed = true;
      return {productId:item.productId,channelId:item.channelId,before:item.before!,documentId:item.documentId};
    });
  }
  async function editorMessage(type: string, sessionId: string) {
    const {task,item} = await access(tasks => bySession(tasks,sessionId),false);
    if (type === 'workflow-before-fill') {
      await checkShop(task);
      const snapshot = await act(item,'snapshot');
      need(JSON.stringify(snapshot.result.images) === JSON.stringify(item.before),'生成主图期间商品图库已变化');
      await access(tasks => {
        const row = bySession(tasks,sessionId).item;
        need(row.status === 'editing','该商品已启动回填');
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
    try {
      await checkShop(task);
      const verified = await act(item,'verify');
      const images = verified.result.images;
      need(images?.length,'无法核实首位图片');
      try {
        const meta = await readSessionMeta(sessionId);
        if (meta) await recordFill({productCode:meta.productCode,title:meta.productTitle || item.title,url:item.url,status:'success'});
      } catch (e) { console.warn('[AIEE] 无法记录换图历史',e); }
      await act(item,'customs',images);
      await checkShop(task);
      const submit = await access(tasks => {
        const pair = bySession(tasks,sessionId);
        need(pair.item.status === 'verifying','任务已中断');
        const allowed = submissionAllowed(pair.task,pair.item);
        pair.item.status = allowed ? 'submitting' : 'review';
        if (!allowed) finish(pair.task);
        return allowed;
      });
      if (submit) {
        const receipt = await act(item,'submit',images);
        need(receipt.result.submitted,'平台提交回执待核实');
        await access(tasks => {
          const pair = bySession(tasks,sessionId);
          pair.item.status = 'submitted'; finish(pair.task);
        });
      }
    } catch (error) { await fail(sessionId,error); throw error; }
    finally { void pump(task.id); }
  }
  type Msg = {type:string; id:string;sessionId:string;productId:string;direct?:boolean;selected?:string[];error?:string};
  async function command(m: Msg,sender: chrome.runtime.MessageSender) {
    const url = new URL(sender.url || 'about:blank');
    const editor = chrome.runtime.getURL('editor/index.html');
    if (url.href.split('?')[0] === editor) {
      need(url.searchParams.get('workflow') === '1' && url.searchParams.get('session') === m.sessionId && Boolean(m.sessionId),'编辑器会话不匹配');
      const source = await access(tasks => bySession(tasks,m.sessionId).item.editorTabId,false);
      need(source == null || source === sender.tab?.id,'请使用任务打开的原编辑器');
      if (m.type === 'workflow-open-manual') await access(tasks => {
        const {item} = bySession(tasks,m.sessionId);
        need(item.status === 'manual','请等任务结束后再打开人工编辑');
        item.manualEditor = true;
      });
      else if (m.type === 'workflow-error') await fail(m.sessionId,m.error || '编辑器处理失败');
      else await editorMessage(m.type,m.sessionId);
      return {ok:true};
    }
    need(url.href.split('?')[0] === chrome.runtime.getURL('workflow/index.html') && url.searchParams.get('id') === m.id,'请从当前任务面板操作');
    const task = await access(tasks => {
      const task = tasks[m.id]; need(task,'未找到任务');
      return task;
    },false);
    if (m.type === 'workflow-focus') {
      const item = task.items.find(i => i.productId === m.productId);
      const live = item?.tabId != null ? await chrome.tabs.get(item.tabId) : undefined;
      const target = identifyProduct(live?.url);
      need(live?.id != null && target && target.productId === item?.productId && target.channelId === item?.channelId,'原商品编辑页已关闭或切换');
      await chrome.tabs.update(live!.id!,{active:true});
    } else if (m.type === 'workflow-start' || m.type === 'workflow-resume') {
      await checkShop(task);
      if (m.type === 'workflow-start') {
        const live = await list(task.sourceTab);
        need(live.shop === task.shop && JSON.stringify(live.items.map(i => i.productId)) === JSON.stringify(task.items.map(i=>i.productId)),
          '当前页商品已变化，请重新读取本页。');
      }
    }
    if (!['workflow-state','workflow-focus'].includes(m.type)) await access(tasks => {
      const task = tasks[m.id];
      switch (m.type) {
        case 'workflow-start': {
          const overlap = Object.values(tasks).some(other => other.id !== task.id && other.epoch === task.epoch &&
            other.items.some(i => i.channelId === task.items[0]?.channelId && m.selected?.includes(i.productId) &&
              ((['running','paused'].includes(other.status) && (isBusy(i) || i.status === 'queued')) ||
                holdsProduct(i))));
          need(!overlap,'所选商品已有换图任务或待核实的编辑页。请先核对现有编辑页，或取消勾选该商品。');
          startBatch(task,m.selected,m.direct); break;
        }
        case 'workflow-mode':
          need(task.kind === 'single' && task.status === 'running' && ['queued','scanning','editing'].includes(task.items[0].status),'换图模式已锁定');
          task.direct = m.direct === true; break;
        case 'workflow-pause': need(task.status === 'running','当前任务无法暂停'); task.status = 'paused'; break;
        case 'workflow-resume': need(task.status === 'paused','当前任务无法继续'); task.status = 'running'; finish(task); break;
        default: throw Error('未知任务操作');
      }
    });
    const current = await access(tasks => tasks[m.id],false);
    if (current.status === 'running' && !current.items.some(isBusy)) void pump(current.id);
    return {ok:true,task:current};
  }
  chrome.runtime.onMessage.addListener((m,sender,reply) => {
    if (typeof m?.type !== 'string' || !m.type.startsWith('workflow-')) return false;
    if (sender.id !== chrome.runtime.id) return false;
    void command(m as Msg,sender).then(reply,e => reply({ok:false,error:messageOf(e)}));
    return true;
  });
  function lostPage(id: number, closed: boolean) {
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
  chrome.tabs.onUpdated.addListener((id,change) => {
    if (change.status === 'loading') lostPage(id,false);
  });
  void access(tasks => Object.values(tasks).filter(t => t.status === 'running' && !t.items.some(isBusy)).map(t=>t.id),false)
    .then(ids => ids.forEach(id => void pump(id))).catch(console.error);
  return {click,claimFill};
}
