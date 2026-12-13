import { afterEach, describe, expect, it, vi } from 'vitest';
import { DARK_POSTER, DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE } from '../../src/shared/template-keys';
import { saveSettings } from '../../src/services/settings';
import { registerWorkflow } from '../../src/background/workflow';
import type { Product, WorkflowTask } from '../../src/background/workflow-state';

const extensionId = 'workflow-test';
const origin = 'chrome-extension://' + extensionId;
const seller = 'https://csp.aliexpress.com/ait/cn_pop';
const listUrl = seller + '/itemManagement/pop_product_manage?channelId=42';
const image = 'https://img.example.com/old.png';
const composed = 'https://img.example.com/new.png';

function item(productId: string): Product {
  return {
    productId, channelId: '42', title: '商品 ' + productId, reason: '平台已有较多相似款',
    url: seller + '/item_product/product_publish?channelId=42&productId=' + productId,
  };
}

function storage() {
  const values = new Map<string, unknown>();
  return {
    async get(keys?: string | string[] | Record<string, unknown>) {
      const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : keys ? Object.keys(keys) : [...values.keys()];
      const fallback = keys && typeof keys === 'object' && !Array.isArray(keys) ? keys : {};
      return Object.fromEntries(names.map(key => [
        key, structuredClone(values.has(key) ? values.get(key) : fallback[key]),
      ]));
    },
    async set(entries: Record<string, unknown>) {
      for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value));
    },
    async remove(keys: string | string[]) {
      for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key);
    },
  };
}

type Reply = { ok: boolean; templateKey?: string; task?: WorkflowTask; error?: string };
type Listener = (message: unknown, sender: chrome.runtime.MessageSender, respond: (reply: Reply) => void) => unknown;

function browser({
  list = false, receipt = true, url, sendReceipt, finishScan, legacyDraft = false, selectedIds = [], gallery, beforeAction,
}: {
  list?: boolean; receipt?: boolean; url?: string; legacyDraft?: boolean; selectedIds?: string[];
  gallery?: {before:string[]; after:string[]};
  beforeAction?: (action: unknown) => Promise<void>;
  sendReceipt?: () => Promise<unknown>; finishScan?: (sessionId: string) => Promise<void>;
} = {}) {
  let nextTab = 2;
  const input: chrome.tabs.Tab = {
    id: 1, url: url ?? (list ? listUrl : item('11').url), active: true, highlighted: false, windowId: 1,
    index: 0, incognito: false, pinned: false, selected: false, discarded: false, autoDiscardable: true,
    groupId: -1, status: 'complete',
  };
  const tabs = new Map([[1, input]]);
  const notifyEditor = vi.fn(async (_message: Record<string,unknown>) => ({ok:true}));
  const onMessage: Listener[] = [];
  const onRemoved: ((id: number) => void)[] = [];
  const onUpdated: ((id: number, info: chrome.tabs.TabChangeInfo, tab:chrome.tabs.Tab) => void)[] = [];
  let liveProducts = ['11', '22', '33'].map(item);
  let liveShop = '42';
  const executeScript = vi.fn(async ({ target, func, args }: {
    target: { tabId: number }; func?: (...args: never[]) => unknown; args?: unknown[];
  }) => {
    const result = await (async () => {
      if (func?.name === 'readRejectedPage') {
        return { ok: true, shop: liveShop, items: structuredClone(liveProducts), selectedIds };
      }
      if (func?.name !== 'productAction') throw Error('Unexpected injected function: ' + func?.name);
      await beforeAction?.(args?.[0]);
      switch (args?.[0]) {
        case 'snapshot': return { ok: true, images: gallery?.before ?? [image] };
        case 'verify':
        case 'customs': return { ok: true, images: gallery?.after ?? [composed, image] };
        case 'submit': return sendReceipt ? sendReceipt() : receipt ? { ok: true, submitted: true } : { ok: true, submitted: false };
        default: throw Error('Unexpected product action: ' + args?.[0]);
      }
    })();
    return [{ result, frameId: 0, documentId: 'source-' + target.tabId }];
  });
  function editorUrl(sessionId: string) {
    return origin + '/editor/index.html?session=' + encodeURIComponent(sessionId) + '&workflow=1';
  }
  async function create(props: { url: string; active?: boolean }) {
    const tab = { ...input, ...props, id: nextTab++, index: tabs.size };
    tabs.set(tab.id, tab);
    return { ...tab };
  }
  const scan = vi.fn(async (_tab: chrome.tabs.Tab, sessionId: string) => {
    const tab = await create({ url: editorUrl(sessionId), active: false });
    await finishScan?.(sessionId);
    return tab.id;
  });
  const update = vi.fn(async (tabId: number, props: Partial<chrome.tabs.Tab>) => {
    const tab = tabs.get(tabId);
    if (!tab) throw Error('No such tab');
    Object.assign(tab, props);
    return { ...tab };
  });
  const event = { addListener: vi.fn(), removeListener: vi.fn() };
  const runtimeStorage = { local: storage(), session: storage() };
  let minimized = false;
  const boundsListeners: (() => void)[] = [];
  function minimize(value:boolean) {
    minimized = value;
    boundsListeners.forEach(listener => listener());
  }
  vi.stubGlobal('chrome', {
    runtime: {
      id: extensionId, getURL: (path: string) => origin + '/' + path.replace(/^\//, ''),
      onMessage: { addListener: (listener: Listener) => onMessage.push(listener) },
      onStartup: event, onInstalled: event, sendMessage:notifyEditor,
    },
    storage: runtimeStorage,
    tabs: {
      create,
      async remove(tabId: number) { close(tabId); },
      async get(tabId: number) {
        const tab = tabs.get(tabId);
        if (!tab) throw Error('No such tab');
        return { ...tab };
      },
      async query() { return [...tabs.values()].map(tab => ({ ...tab })); },
      update,
      onUpdated: { addListener: (listener: typeof onUpdated[number]) => onUpdated.push(listener) },
      onRemoved: { addListener: (listener: typeof onRemoved[number]) => onRemoved.push(listener) },
      onReplaced: event,
    },
    windows: {
      update: vi.fn().mockResolvedValue({}),
      get: async (id:number) => ({id, state:id === 1 && minimized ? 'minimized' : 'normal'}),
      onBoundsChanged:{addListener:(listener:()=>void) => boundsListeners.push(listener)},
      onFocusChanged:event,
    },
    scripting: { executeScript },
    action: {
      setBadgeText: vi.fn().mockResolvedValue(undefined),
      setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
    },
  });
  if (legacyDraft) {
    const key = 'main-image-workflows-v1';
    void runtimeStorage.session.set({[key+'-browser']:'existing'});
    void runtimeStorage.local.set({[key]:{old:{id:'old',epoch:'existing',shop:'42',kind:'batch',status:'draft',direct:false,
      sourceTab:1,windowId:1,items:liveProducts.map(row=>({...row,status:'queued'}))}}});
  }
  const workflow = registerWorkflow(scan);

  function post(message: Record<string, unknown>, url: string, tab?: chrome.tabs.Tab): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const sender = { frameId: 0, id: extensionId, url, origin, tab, documentId: 'extension-' + (tab?.id ?? 'editor') };
      const pending = onMessage.map(listener => listener(message, sender, resolve));
      if (!pending.includes(true)) reject(Error('No workflow listener handled ' + message.type));
    });
  }

  function panel(latest = false) {
    const panels = [...tabs.values()].filter(tab => tab.url?.startsWith(origin + '/options/index.html?id='));
    const panelTab = latest ? panels.at(-1) : panels[0];
    const url = panelTab?.url ?? origin + '/options/index.html';
    return async (type: string, values: Record<string, unknown> = {}) => {
      const id = new URL(url).searchParams.get('id') ?? (await post({type:'workflow-latest'},url)).task?.id;
      return post({ type: 'workflow-' + type, id, ...values }, url, panelTab);
    };
  }

  async function editor(sessionId: string, type: string, values: Record<string,unknown> = {}) {
    const url = editorUrl(sessionId);
    const tab = [...tabs.values()].find(candidate => candidate.url === url ||
      candidate.url === url.replace('workflow=1','manual=1'));
    if (!tab) throw Error('No workflow editor');
    if (type === 'before-fill' && !('templateId' in values)) {
      const decision = await post({type:'workflow-template',sessionId,materialCount:2},url,tab);
      if (!decision.ok || !decision.templateKey) return decision;
      const [templateId,templateVersion] = decision.templateKey.split('@');
      values = {templateId,templateVersion,...values};
    }
    return post({ type: 'workflow-' + type, sessionId, ...values }, tab.url!, tab);
  }

  function claimFromEditor(session: string) {
    const url = editorUrl(session);
    const tab = [...tabs.values()].find(t => t.url === url || t.url === url.replace('workflow=1','manual=1'));
    return workflow.claimFill(session, tab?.id);
  }

  function submitCalls() {
    return executeScript.mock.calls.filter(([request]) => request.args?.[0] === 'submit');
  }

  function close(tabId: number) {
    tabs.delete(tabId);
    for (const listener of onRemoved) listener(tabId);
  }

  function restart() {
    runtimeStorage.session = storage();
    onMessage.length = onRemoved.length = onUpdated.length = 0;
    return registerWorkflow(scan);
  }

  function changeList(products: string[], shop = '42') {
    liveShop = shop;
    liveProducts = products.map(id => {
      const product = item(id);
      return { ...product, channelId: shop, url: product.url.replace('channelId=42', 'channelId=' + shop) };
    });
  }

  function overlay(action = 'read', values: Record<string,unknown> = {}, tab = input) {
    return post({type:'workflow-panel', action, ...values}, tab.url!, tab);
  }
  function navigate(tab:chrome.tabs.Tab, url:string, title:string) {
    Object.assign(tab,{url,title,status:'loading'});
    onUpdated.forEach(fn=>fn(tab.id!,{status:'loading',url},{...tab}));
    tab.status = 'complete';
    onUpdated.forEach(fn=>fn(tab.id!,{status:'complete'},{...tab}));
  }
  return { input, workflow, scan, tabs, panel, overlay, editor, notifyEditor, claimFromEditor, submitCalls, close, restart, changeList, minimize, navigate };
}

afterEach(() => vi.unstubAllGlobals());

describe('workflow coordinator', () => {
  const success = {url:seller + '/itemPublish/publish_success?lang=zh&productId=11&channelId=42',title:'提交商品基础信息成功'};
  it.each(['empty','rejected','delayed','redirectAfterToast','restart'])('checks the matching result page without replaying submit (%s)',async mode => {
    const app = browser({sendReceipt:async () => {
      if (mode === 'restart') return {ok:true,submitted:false};
      Object.assign(app.input,success);
      if (mode === 'rejected') throw Error('Frame was removed');
      if (mode === 'delayed' || mode === 'redirectAfterToast') {
        app.input.status = 'loading';
        setTimeout(() => {app.input.status='complete';},75);
        if (mode === 'redirectAfterToast') return {ok:true,submitted:true};
      }
      return undefined;
    }});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    await app.editor(session,'before-fill');
    await app.claimFromEditor(session);
    const reply = await app.editor(session,'filled');
    if (mode === 'restart') {
      expect((await app.panel()('state')).task?.items[0].status).toBe('unknown');
      Object.assign(app.input,success);
      app.restart();
    } else expect(reply.ok).toBe(true);
    const row = (await app.panel()('state')).task?.items[0];
    expect(row?.status).toBe('submitted');
    expect(row?.detail).toBeUndefined();
    expect(app.submitCalls()).toHaveLength(1);
    await vi.waitFor(()=>expect(app.tabs.size).toBe(0));
  });

  it('closes the original pair only after the seller later submits a review item',async () => {
    const app = browser({list:true,selectedIds:['11']});
    await saveSettings({directSubmit:false});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const [product,session] = app.scan.mock.calls[0];
    await app.editor(session,'before-fill');
    await app.claimFromEditor(session);
    await app.editor(session,'filled');
    expect(app.tabs.size).toBe(3);
    app.navigate(app.tabs.get(product.id!)!,success.url,success.title);
    await vi.waitFor(()=>expect([...app.tabs.keys()]).toEqual([app.input.id]));
    expect((await app.panel()('state')).task?.items[0].status).toBe('submitted');
    expect(app.submitCalls()).toHaveLength(0);
  });

  it('closes the remaining matching editor when the product page has changed',async () => {
    const app = browser({sendReceipt:async () => {
      app.input.url = item('22').url;
      return {ok:true,submitted:true};
    }});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    await app.editor(session,'before-fill');
    await app.claimFromEditor(session);
    expect((await app.editor(session,'filled')).ok).toBe(true);
    await vi.waitFor(()=>expect([...app.tabs.keys()]).toEqual([app.input.id]));
  });
  it('leaves a repurposed product tab and a manual editor open after a successful response', async () => {
    const app = browser({sendReceipt:async () => {
      app.input.pendingUrl = item('22').url;
      const canvas = [...app.tabs.values()].find(tab => tab.url?.includes('workflow=1'))!;
      canvas.url = canvas.url!.replace('workflow=1','manual=1');
      return {ok:true,submitted:true};
    }});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    await app.editor(session,'before-fill');
    await app.claimFromEditor(session);
    expect((await app.editor(session,'filled')).ok).toBe(true);
    expect((await app.panel()('state')).task?.items[0].status).toBe('submitted');
    expect(app.tabs.size).toBe(2);
  });
  it('does not accept a different product, and reconciles only checked attempts without a second click',async () => {
    const app = browser({sendReceipt:async () => {
      Object.assign(app.input,success,{url:success.url.replace('productId=11','productId=22')});
      return undefined;
    }});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    await app.editor(session,'before-fill');
    await app.claimFromEditor(session);
    await app.editor(session,'filled');
    const request = app.panel();
    expect((await request('state')).task?.items[0].status).toBe('unknown');
    expect((await request('confirm-receipts',{selected:[session,'stale']})).ok).toBe(false);
    expect((await request('confirm-receipts',{selected:[session]})).task?.items[0].status).toBe('submitted');
    expect((await request('confirm-receipts',{selected:[session]})).ok).toBe(false);
    expect(app.submitCalls()).toHaveLength(1);
  });
  it('holds the queue while minimized and never undoes an explicit pause on restore', async () => {
    const app = browser({list:true});
    app.minimize(true);
    await app.workflow.click(app.input);
    const state = async () => (await app.panel()('state')).task!;
    await vi.waitFor(async () => expect((await state()).minimizedAt).toBeDefined());
    expect(app.scan).not.toHaveBeenCalled();
    expect((await app.panel()('pause')).ok).toBe(true);
    app.minimize(false);
    await vi.waitFor(async () => expect((await state()).minimizedAt).toBeUndefined());
    expect((await state()).status).toBe('paused');
    expect(app.scan).not.toHaveBeenCalled();
    await app.panel()('resume');
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
  });

  it('resumes a minimized queue once and ignores unrelated windows', async () => {
    const app = browser({list:true});
    app.minimize(true);
    await app.workflow.click(app.input);
    await vi.waitFor(async () => expect((await app.panel()('state')).task?.minimizedAt).toBeDefined());
    expect(app.scan).not.toHaveBeenCalled();
    app.minimize(false);
    app.minimize(false);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    expect((await app.panel()('state')).task?.minimizedAt).toBeUndefined();
    const other = browser();
    other.input.windowId = 2;
    other.minimize(true);
    await other.workflow.click(other.input);
    await vi.waitFor(()=>expect(other.scan).toHaveBeenCalledOnce());
  });
  it('suspends fill and customs in place, then submits only once after restore', async () => {
    const app = browser({beforeAction: async action => {
      if (action === 'verify') app.minimize(true);
    }});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    const state = async () => (await app.panel()('state')).task!;
    app.minimize(true);
    const fill = app.editor(session,'before-fill');
    await vi.waitFor(async () => expect((await state()).minimizedAt).toBeDefined());
    expect((await state()).items[0].status).toBe('editing');
    expect(await app.overlay()).toMatchObject({panel:{pauseReason:expect.stringContaining('最小化')}});
    app.minimize(false);
    expect((await fill).ok).toBe(true);
    await app.claimFromEditor(session);
    const result = app.editor(session,'filled');
    await vi.waitFor(async () => expect((await state()).minimizedAt).toBeDefined());
    expect(app.submitCalls()).toHaveLength(0);
    app.minimize(false);
    app.minimize(false);
    expect((await result).ok).toBe(true);
    expect(app.submitCalls()).toHaveLength(1);
    expect((await state()).items[0].status).toBe('submitted');
  });
  it('refuses an upload retry if the original gallery changed and retries once it is intact',async()=>{
    const gallery = {before:[image],after:[composed,image]};
    const app = browser({gallery});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    await app.editor(sessionId,'before-fill');
    await app.claimFromEditor(sessionId);
    await app.editor(sessionId,'error',{error:'上传失败'});
    const task = (await app.panel()('state')).task!;
    const action = {id:task.id, productId:'11', sessionId};
    gallery.before = [composed,image];
    expect((await app.overlay('retry',action)).ok).toBe(false);
    gallery.before = [image];
    expect((await app.overlay('retry',action)).ok).toBe(true);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledTimes(2));
    await expect(app.claimFromEditor(sessionId)).rejects.toThrow();
  });
  it('keeps a skipped in-flight submission pending review when its receipt arrives late',async()=>{
    let finish!: (value:unknown) => void;
    const receipt = new Promise(resolve => { finish = resolve; });
    const app = browser({sendReceipt:()=>receipt});
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    await app.editor(sessionId,'before-fill');
    await app.claimFromEditor(sessionId);
    const filling = app.editor(sessionId,'filled');
    await vi.waitFor(()=>expect(app.submitCalls()).toHaveLength(1));
    const task = (await app.panel()('state')).task!;
    const action = {id:task.id, productId:'11', sessionId};
    expect((await app.overlay('skip',action)).ok).toBe(true);
    finish({ok:true,submitted:true});
    await filling;
    expect((await app.panel()('state')).task?.items[0].status).toBe('unknown');
    expect((await app.overlay('retry',action)).ok).toBe(false);
    expect(app.submitCalls()).toHaveLength(1);
  });
  it('binds the panel to the original list, product and editor tabs and hides unselected rows',async()=>{
    const app = browser({list:true,selectedIds:['11']});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const [product,session] = app.scan.mock.calls[0];
    const editor = [...app.tabs.values()].find(tab => tab.url?.includes(session))!;
    await app.editor(session,'timing',{stage:'compose',durationMs:500});
    expect(await app.overlay()).toMatchObject({panel:{current:{stage:'检查图层'}}});
    await app.editor(session,'preparation',{phase:'brand'});
    expect(await app.overlay()).toMatchObject({panel:{current:{stage:'等待品牌标志'}}});
    await app.editor(session,'preparation',{phase:'export'});
    expect(await app.overlay()).toMatchObject({panel:{current:{stage:'导出主图'}}});
    for (const tab of [app.input,product,editor]) {
      expect(await app.overlay('read',{},tab)).toMatchObject({panel:{total:1,queued:0,current:{productId:'11'}}});
    }
    expect(await app.overlay('read',{},{...app.input,url:listUrl.replace('42','43')})).not.toHaveProperty('panel.current');
    expect(await app.overlay('read',{},{...editor,id:900})).not.toHaveProperty('panel.current');
  });
  it('skips a blocked scan without waiting for it, rejects stale controls and fences off late editor callbacks',async()=>{
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const app = browser({list:true, finishScan: () => blocked});
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const first = app.scan.mock.calls[0][1];
    const task = (await app.panel()('state')).task!;
    const control = {id:task.id, productId:'11', sessionId:first};
    expect((await app.overlay()).ok).toBe(true);
    expect(JSON.stringify(await app.overlay())).not.toContain('https://');
    expect((await app.overlay('skip',control,{...app.input,id:999})).ok).toBe(false);
    expect((await app.overlay('skip',control)).ok).toBe(true);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledTimes(2));
    expect((await app.overlay('skip',control)).ok).toBe(false);
    release();
    expect((await app.editor(first,'before-fill')).ok).toBe(false);
    expect((await app.panel()('state')).task?.items.map(i=>i.status)).toEqual(['skipped','editing','queued']);
  });
  it('retries a failed item once in a fresh session and protects an upload already in progress',async()=>{
    const app = browser();
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledOnce());
    const first = app.scan.mock.calls[0][1];
    await app.editor(first,'error',{error:'准备主图超时'});
    const task = (await app.panel()('state')).task!;
    const control = {id:task.id, productId:'11', sessionId:first};
    const attempts = await Promise.all([app.overlay('retry',control),app.overlay('retry',control)]);
    expect(attempts.filter(r=>r.ok)).toHaveLength(1);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledTimes(2));
    const sessionId = app.scan.mock.calls[1][1];
    expect(sessionId).not.toBe(first);
    expect((await app.editor(first,'before-fill')).ok).toBe(false);
    await app.editor(sessionId,'before-fill');
    await app.claimFromEditor(sessionId);
    expect((await app.overlay('retry',{...control,sessionId})).ok).toBe(false);
    expect((await app.overlay('skip',{...control,sessionId})).ok).toBe(true);
    expect((await app.editor(sessionId,'filled')).ok).toBe(false);
    expect(app.submitCalls()).toHaveLength(0);
  });
  it('identifies unsupported toolbar pages and logs committed task stages without storing page data', async () => {
    const app = browser();
    await expect(app.workflow.click({...app.input, url:'https://example.org/?token=private'}))
      .rejects.toMatchObject({code:'E_UNSUPPORTED_PAGE'});
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const stored = await chrome.storage.local.get('aiee:activity-log');
    const entries = stored['aiee:activity-log'];
    expect(entries.map((entry: {message:string}) => entry.message)).toEqual(expect.arrayContaining([
      '商品 11 · 读取商品', '商品 11 · 生成主图',
    ]));
    expect(JSON.stringify(entries)).not.toMatch(/https?:|token=|private/);
  });

  it('replaces a pinned choice with an enabled revision and stops on an empty managed catalog', async () => {
    const app = browser();
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    const plan = (keys:string[]) => app.editor(sessionId, 'template', {
      materialCount:2,catalog:keys.map(key => ({key,name:'工作台新版式'})),
    });
    expect(await plan([DEFAULT_TEMPLATE_KEY])).toMatchObject({ok:true,templateKey:DEFAULT_TEMPLATE_KEY});
    const revised = 'three_pose_figure_collage_white@2.4';
    expect(await plan([revised])).toMatchObject({ok:true,templateKey:revised});
    expect((await app.panel()('state')).task?.items[0].templateName).toBe('工作台新版式');
    expect(await plan([])).toMatchObject({ok:false});
    expect(await plan([DEFAULT_TEMPLATE_KEY])).toMatchObject({ok:true,templateKey:DEFAULT_TEMPLATE_KEY});
  });

  it('rebuilds the layout of a saved protocol failure without reclaiming a fill', async () => {
    const app = browser();
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    await app.editor(sessionId, 'error', { error: '未知的编辑器请求' });
    const reply = await app.editor(sessionId, 'template', { materialCount: 6 });
    expect(reply).toMatchObject({ ok: true, layoutOnly: true });
    await expect(app.claimFromEditor(sessionId)).rejects.toThrow();
  });

  it.each([
    { direct: false, receipt: true, expected: 'review', count: 0 },
    { direct: true, receipt: true, expected: 'submitted', count: 1 },
    { direct: true, receipt: false, expected: 'unknown', count: 1 },
  ])('ends in $expected with $count platform submissions, even when completion is delivered twice', async ({
    direct, receipt, expected, count,
  }) => {
    const app = browser({ receipt });
    await saveSettings({directSubmit:!direct,singleDirectSubmit:direct});
    await app.workflow.click(app.input);
    const request = app.panel();
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    expect([...app.tabs.values()].every(tab => !tab.url?.includes('/workflow/') && !tab.url?.includes('/options/'))).toBe(true);
    await saveSettings({singleDirectSubmit:!direct});
    expect((await app.editor(sessionId, 'before-fill')).ok).toBe(true);
    expect((await app.editor(sessionId, 'paste-manual')).ok).toBe(false);
    await expect(app.workflow.claimFill(sessionId, app.input.id)).rejects.toThrow('原编辑器');
    expect(await app.claimFromEditor(sessionId)).toMatchObject({
      productId: '11', channelId: '42', before: [image], documentId: 'source-1',
    });
    await expect(app.claimFromEditor(sessionId)).rejects.toThrow();

    const canvas = [...app.tabs.values()].find(tab => tab.url?.includes('session=' + sessionId))!;
    const duplicate = await chrome.tabs.create({url:canvas.url});
    const completions = await Promise.all([app.editor(sessionId, 'filled'), app.editor(sessionId, 'filled')]);
    expect(completions.filter(reply => reply.ok)).toHaveLength(expected === 'unknown' ? 0 : 1);
    await vi.waitFor(async () => {
      expect((await request('state')).task?.items[0].status).toBe(expected);
    });
    expect(app.submitCalls()).toHaveLength(count);
    if (expected === 'submitted') await vi.waitFor(() => {
      expect(app.tabs.has(canvas.id!)).toBe(false);
      expect(app.tabs.has(app.input.id!)).toBe(false);
    });
    else {
      expect(app.tabs.has(canvas.id!)).toBe(true);
      expect(app.tabs.has(app.input.id!)).toBe(true);
    }
    expect(app.tabs.has(duplicate.id!)).toBe(true);
    const finished = (await request('state')).task;
    expect(finished?.direct).toBe(direct);

    if (expected === 'review' || expected === 'unknown') {
      await app.workflow.click(app.input);
      expect((await app.panel(true)('state')).task?.id).toBe(finished?.id);
      expect(app.scan).toHaveBeenCalledOnce();
      expect(app.submitCalls()).toHaveLength(count);
    }
  });

  it('starts the current rejected page on one click without opening settings or duplicating a batch', async () => {
    const app = browser({list:true});
    await saveSettings({singleDirectSubmit:true});
    await Promise.all([app.workflow.click(app.input),app.workflow.click(app.input)]);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const request = app.panel();
    const batch = (await request('state')).task!;
    expect(batch.items.map(i=>i.productId)).toEqual(['11','22','33']);
    expect(batch.direct).toBe(false);
    expect([...app.tabs.values()].some(t=>t.url?.includes('/options/') || t.url?.includes('/workflow/'))).toBe(false);
    app.changeList(['44']);
    for (const [i,id] of ['11','22','33'].entries()) {
      await vi.waitFor(() => expect(app.scan).toHaveBeenCalledTimes(i+1));
      const [tab,session] = app.scan.mock.calls[i];
      expect(tab.url).toBe(item(id).url);
      expect((await app.editor(session,'before-fill')).ok).toBe(true);
      await app.claimFromEditor(session);
      expect((await app.editor(session,'filled')).ok).toBe(true);
    }
    expect((await request('state')).task?.items.map(i=>i.status)).toEqual(['review','review','review']);
    expect(app.submitCalls()).toHaveLength(0);
    app.changeList(['22','44']);
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledTimes(4));
    expect(app.scan.mock.calls[3][0].url).toBe(item('44').url);
  });

  it('uses the batch preference when just one product is selected on the list', async () => {
    const app = browser({list:true, selectedIds:['11']});
    await saveSettings({directSubmit:true});
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    expect((await app.editor(session,'before-fill')).ok).toBe(true);
    await app.claimFromEditor(session);
    expect((await app.editor(session,'filled')).ok).toBe(true);
    expect(app.submitCalls()).toHaveLength(1);
    expect((await app.panel()('state')).task?.items.map(row => row.status)).toEqual(['submitted','skipped','skipped']);
    await vi.waitFor(()=>expect([...app.tabs.keys()]).toEqual([app.input.id]));
  });

  it('keeps the in-flight row for manual review and starts no other row until resume', async () => {
    const app = browser({ list: true, selectedIds:['11','22'] });
    await saveSettings({directSubmit:true});
    await app.workflow.click(app.input);
    const request = app.panel();
    expect((await request('state')).task?.direct).toBe(true);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    expect((await app.editor(session, 'before-fill')).ok).toBe(true);
    await app.claimFromEditor(session);

    expect((await request('pause')).ok).toBe(true);
    expect((await app.editor(session, 'filled')).ok).toBe(true);
    expect((await request('state')).task?.items.map(row => row.status)).toEqual(['review', 'queued', 'skipped']);
    expect(app.submitCalls()).toHaveLength(0);
    expect(app.scan).toHaveBeenCalledOnce();

    expect((await request('resume')).ok).toBe(true);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledTimes(2));
    expect(app.scan.mock.calls[1][0].url).toBe(item('22').url);
  });

  it('turns a persisted in-flight submit into unknown after browser restart without replaying it', async () => {
    const app = browser({ sendReceipt: () => new Promise(() => undefined) });
    await saveSettings({singleDirectSubmit:true});
    await app.workflow.click(app.input);
    const request = app.panel();
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    expect((await app.editor(session, 'before-fill')).ok).toBe(true);
    await app.claimFromEditor(session);
    void app.editor(session, 'filled');

    await vi.waitFor(() => expect(app.submitCalls()).toHaveLength(1));
    expect((await request('state')).task?.items[0].status).toBe('submitting');
    app.restart();
    const recovered = (await request('state')).task;
    expect(recovered?.status).toBe('done');
    expect(recovered?.direct).toBe(false);
    expect(recovered?.items[0].status).toBe('unknown');
    expect(recovered?.items[0].tabId).toBeUndefined();
    expect((await app.editor(session, 'filled')).ok).toBe(false);
    expect(app.submitCalls()).toHaveLength(1);
  });

  it('clears a review row when its seller tab closes', async () => {
    const app = browser();
    await app.workflow.click(app.input);
    const request = app.panel();
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    expect((await app.editor(session, 'before-fill')).ok).toBe(true);
    await app.claimFromEditor(session);
    expect((await app.editor(session, 'filled')).ok).toBe(true);
    expect((await request('state')).task?.items[0].status).toBe('review');

    app.close(app.input.id!);
    const row = (await request('state')).task?.items[0];
    expect(row?.status).toBe('manual');
    expect(row?.tabId).toBeUndefined();
    expect((await request('focus', { productId: '11' })).ok).toBe(false);
  });

  it('replaces a legacy draft with the currently filtered list before starting', async () => {
    const app = browser({list:true,legacyDraft:true});
    const request = app.panel();
    expect((await request('state')).task?.status).toBe('draft');
    app.changeList(['22','44']);
    expect((await request('start',{selected:['11']})).ok).toBe(false);
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    expect(app.scan.mock.calls[0][0].url).toBe(item('22').url);
    const fresh = (await request('state')).task!;
    expect(fresh.id).not.toBe('old');
    expect(fresh.items.map(i=>i.productId)).toEqual(['22','44']);
  });

  it('starts with an inferred shop and blocks fill after a same-URL shop switch', async () => {
    const app = browser({ list: true, url: listUrl.split('?')[0] });
    await saveSettings({directSubmit:true});
    await app.workflow.click(app.input);
    const request = app.panel();
    expect((await request('state')).task?.direct).toBe(true);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    app.changeList(['11', '22', '33'], '84');
    expect((await app.editor(session, 'before-fill')).ok).toBe(false);
    await expect(app.claimFromEditor(session)).rejects.toThrow();
    expect(app.submitCalls()).toHaveLength(0);
  });

  it('advances the batch when a row finishes before its scanner callback returns', async () => {
    let releaseScan!: () => void;
    const firstScan = new Promise<void>(resolve => { releaseScan = resolve; });
    let scanCount = 0;
    const app = browser({ list: true, finishScan: async () => {
      if (++scanCount === 1) await firstScan;
    } });
    await app.workflow.click(app.input);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    try {
      expect((await app.editor(session, 'before-fill')).ok).toBe(true);
      await app.claimFromEditor(session);
      expect((await app.editor(session, 'filled')).ok).toBe(true);
    } finally {
      releaseScan();
    }
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledTimes(2));
  });
});

it('preserves the generated editor and resumes the exact session only after returning to the original shop', async () => {
  const app = browser({list:true});
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const session = app.scan.mock.calls[0][1];
  const request = app.panel();
  const first = (await request('state')).task!.items[0];
  app.changeList(['11'],'88');
  const denied = await app.editor(session,'before-fill');
  expect(denied.ok).toBe(false);
  expect(denied.error).toContain('店铺核验暂停：');
  await app.editor(session,'error',{error:denied.error});
  const paused = (await request('state')).task!;
  expect(paused.status).toBe('paused');
  expect(paused.items[0]).toMatchObject({status:'editing',sessionId:session,tabId:first.tabId,editorTabId:first.editorTabId,documentId:first.documentId});
  expect((await request('resume')).ok).toBe(false);
  expect(app.notifyEditor).not.toHaveBeenCalled();
  app.changeList(['22'],'42');
  expect((await request('resume')).ok).toBe(true);
  expect(app.notifyEditor).toHaveBeenCalledTimes(1);
  expect(app.notifyEditor).toHaveBeenCalledWith({type:'AIEE_RESUME_DRAFT',sessionId:session,editorTabId:first.editorTabId});
  expect(app.scan).toHaveBeenCalledOnce();
  expect((await app.editor(session,'before-fill')).ok).toBe(true);
  expect(await app.claimFromEditor(session)).toMatchObject({productId:'11',channelId:'42'});
  expect(app.submitCalls()).toHaveLength(0);
});


it('uses a newly enabled fourth style, then restarts the managed rotation without submitting', async () => {
  const gallery = {before:[image],after:[composed,image]};
  const app = browser({list:true, gallery});
  app.changeList(['11']);
  const rotation = [DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE, DARK_POSTER, 'new_public@2.1'];
  const keys = [...rotation,DEFAULT_TEMPLATE_KEY];
  for (const [index,key] of keys.entries()) {
    await app.workflow.click(app.input);
    await vi.waitFor(()=>expect(app.scan).toHaveBeenCalledTimes(index+1));
    const sessionId = app.scan.mock.calls[index][1];
    const result = await app.editor(sessionId,'template',{materialCount:2,catalog:rotation.map(key=>({key,name:key}))});
    expect(result).toMatchObject({ok:true,templateKey:key});
    const [templateId,templateVersion] = key.split('@');
    expect((await app.editor(sessionId,'before-fill',{templateId,templateVersion})).ok).toBe(true);
    expect(await app.claimFromEditor(sessionId)).toMatchObject({channelId:'42',productId:'11',before:gallery.before});
    expect((await app.editor(sessionId,'filled')).ok).toBe(true);
    const task = (await app.panel()('state')).task!;
    expect(task.direct).toBe(false);
    const row = task.items[0];
    expect(row).toMatchObject({status:'review', appliedTemplate:{id:templateId,version:templateVersion}});
    expect(app.submitCalls()).toHaveLength(0);
    if (index < keys.length - 1) {
      // Reopen the product with the previous batch's verified image in the first slot.
      app.close(row.tabId!);
      await vi.waitFor(async()=>expect((await app.panel()('state')).task?.items[0].tabId).toBeUndefined());
      gallery.before = gallery.after;
      gallery.after = [`https://img.example.com/next-${index}.png`, ...gallery.before];
    }
  }
});


it('hands off only this product, lets layout finish and rejects late automatic fills', async () => {
  const app = browser({list:true,selectedIds:['11','22']});
  await saveSettings({directSubmit:true});
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const session = app.scan.mock.calls[0][1];
  expect(await app.editor(session,'open-manual')).toMatchObject({ok:true});
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledTimes(2));
  const editor = [...app.tabs.values()].find(tab => tab.url?.includes(session))!;
  editor.url = editor.url!.replace('workflow=1','manual=1');
  expect(await app.editor(session,'template',{materialCount:3})).toMatchObject({ok:true,layoutOnly:true,templateKey:DEFAULT_TEMPLATE_KEY});
  expect((await app.editor(session,'before-fill')).ok).toBe(false);
  await expect(app.claimFromEditor(session)).rejects.toThrow('该任务已尝试回填');
  const task = (await app.panel()('state')).task!;
  expect(task.items[0]).toMatchObject({status:'manual',manualEditor:true});
  expect(task.items[1].status).toBe('editing');
  expect(task.direct).toBe(true);
  await expect(app.workflow.claimFill(session,task.items[0].editorTabId,true)).resolves.toMatchObject({productId:'11'});
  expect(app.submitCalls()).toHaveLength(0);
});

it.each([false,true])('blocks automatic completion when taken over during fill (claimed=%s)', async claimed => {
  const app = browser();
  await saveSettings({singleDirectSubmit:true});
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const session = app.scan.mock.calls[0][1];
  expect((await app.editor(session,'before-fill')).ok).toBe(true);
  if (claimed) await app.claimFromEditor(session);
  expect((await app.editor(session,'open-manual')).ok).toBe(true);
  await expect(app.claimFromEditor(session)).rejects.toThrow();
  expect((await app.editor(session,'filled')).ok).toBe(false);
  expect(app.submitCalls()).toHaveLength(0);
  expect((await app.panel()('state')).task?.items[0].status).toBe('manual');
});

it.each(['verify','customs'])('honours takeover while %s is awaiting the page', async stage => {
  const actions: unknown[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const app = browser({beforeAction: async action => {
    actions.push(action);
    if (action === stage) await pending;
  }});
  await saveSettings({singleDirectSubmit:true});
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const session = app.scan.mock.calls[0][1];
  expect((await app.editor(session,'before-fill')).ok).toBe(true);
  await app.claimFromEditor(session);
  const completion = app.editor(session,'filled');
  await vi.waitFor(() => expect(actions).toContain(stage));
  expect((await app.editor(session,'open-manual')).ok).toBe(true);
  release();
  await completion;
  expect(actions.at(-1)).toBe(stage);
  expect(app.submitCalls()).toHaveLength(0);
  expect((await app.panel()('state')).task?.items[0]).toMatchObject({status:'manual',manualEditor:true});
});

it('hands the current editor to a paste before fill, even when direct submit was enabled', async () => {
  const app = browser();
  await saveSettings({singleDirectSubmit:true});
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const session = app.scan.mock.calls[0][1];
  expect((await app.editor(session,'paste-manual')).ok).toBe(true);
  expect((await app.editor(session,'before-fill')).ok).toBe(false);
  const task = (await app.panel()('state')).task!;
  expect(task.items[0]).toMatchObject({status:'manual',manualEditor:true});
  expect(app.submitCalls()).toHaveLength(0);
});


it.each([true,false])('restores the product for customs only from its own foreground generator (%s)', async foreground => {
  const app = browser();
  await app.workflow.click(app.input);
  await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
  const sessionId = app.scan.mock.calls[0][1];
  const editor = [...app.tabs.values()].find(tab => tab.url?.includes('session=' + sessionId))!;
  editor.active = foreground;
  expect((await app.editor(sessionId,'before-fill')).ok).toBe(true);
  await app.claimFromEditor(sessionId);
  expect((await app.editor(sessionId,'filled')).ok).toBe(true);
  if (foreground) expect(chrome.tabs.update).toHaveBeenCalledWith(app.input.id,{active:true});
  else expect(chrome.tabs.update).not.toHaveBeenCalled();
  expect(app.submitCalls()).toHaveLength(0);
});
