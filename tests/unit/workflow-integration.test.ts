import { afterEach, describe, expect, it, vi } from 'vitest';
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

type Reply = { ok: boolean; task?: WorkflowTask; error?: string };
type Listener = (message: unknown, sender: chrome.runtime.MessageSender, respond: (reply: Reply) => void) => unknown;

function browser({
  list = false, receipt = true, url, sendReceipt, finishScan,
}: {
  list?: boolean; receipt?: boolean; url?: string;
  sendReceipt?: () => Promise<unknown>; finishScan?: (sessionId: string) => Promise<void>;
} = {}) {
  let nextTab = 2;
  const input: chrome.tabs.Tab = {
    id: 1, url: url ?? (list ? listUrl : item('11').url), active: true, highlighted: false, windowId: 1,
    index: 0, incognito: false, pinned: false, selected: false, discarded: false, autoDiscardable: true,
    groupId: -1, status: 'complete',
  };
  const tabs = new Map([[1, input]]);
  const onMessage: Listener[] = [];
  const onRemoved: ((id: number) => void)[] = [];
  const onUpdated: ((id: number, info: chrome.tabs.TabChangeInfo) => void)[] = [];
  let liveProducts = ['11', '22', '33'].map(item);
  let liveShop = '42';
  const executeScript = vi.fn(async ({ target, func, args }: {
    target: { tabId: number }; func?: (...args: never[]) => unknown; args?: unknown[];
  }) => {
    const result = await (async () => {
      if (func?.name === 'readRejectedPage') {
        return { ok: true, shop: liveShop, items: structuredClone(liveProducts) };
      }
      if (func?.name !== 'productAction') throw Error('Unexpected injected function: ' + func?.name);
      switch (args?.[0]) {
        case 'snapshot': return { ok: true, images: [image] };
        case 'verify':
        case 'customs': return { ok: true, images: [composed, image] };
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
  vi.stubGlobal('chrome', {
    runtime: {
      id: extensionId, getURL: (path: string) => origin + '/' + path.replace(/^\//, ''),
      onMessage: { addListener: (listener: Listener) => onMessage.push(listener) },
      onStartup: event, onInstalled: event,
    },
    storage: runtimeStorage,
    tabs: {
      create,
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
    windows: { update: vi.fn().mockResolvedValue({}) },
    scripting: { executeScript },
    action: {
      setBadgeText: vi.fn().mockResolvedValue(undefined),
      setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
    },
  });
  const workflow = registerWorkflow(scan);

  function post(message: Record<string, unknown>, url: string, tab?: chrome.tabs.Tab): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const sender = { frameId: 0, id: extensionId, url, origin, tab, documentId: 'extension-' + (tab?.id ?? 'editor') };
      const pending = onMessage.map(listener => listener(message, sender, resolve));
      if (!pending.includes(true)) reject(Error('No workflow listener handled ' + message.type));
    });
  }

  function panel(latest = false) {
    const panels = [...tabs.values()].filter(tab => tab.url?.startsWith(origin + '/workflow/index.html'));
    const panelTab = latest ? panels.at(-1) : panels[0];
    if (!panelTab?.url) throw Error('No workflow panel');
    const { url } = panelTab;
    const id = new URL(url).searchParams.get('id');
    return (type: string, values: Record<string, unknown> = {}) => post({ type: 'workflow-' + type, id, ...values }, url, panelTab);
  }

  function editor(sessionId: string, type: string) {
    const url = editorUrl(sessionId);
    const tab = [...tabs.values()].find(candidate => candidate.url === url);
    if (!tab) throw Error('No workflow editor');
    return post({ type: 'workflow-' + type, sessionId }, url, tab);
  }

  function claimFromEditor(session: string) {
    const tab = [...tabs.values()].find(t => t.url === editorUrl(session));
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

  return { input, workflow, scan, tabs, panel, editor, claimFromEditor, submitCalls, close, restart, changeList };
}

afterEach(() => vi.unstubAllGlobals());

describe('workflow coordinator', () => {
  it.each([
    { direct: false, receipt: true, expected: 'review', count: 0 },
    { direct: true, receipt: true, expected: 'submitted', count: 1 },
    { direct: true, receipt: false, expected: 'unknown', count: 1 },
  ])('ends in $expected with $count platform submissions, even when completion is delivered twice', async ({
    direct, receipt, expected, count,
  }) => {
    const app = browser({ receipt });
    await app.workflow.click(app.input);
    const request = app.panel();
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const sessionId = app.scan.mock.calls[0][1];
    if (direct) expect((await request('mode', { direct: true })).ok).toBe(true);
    expect((await app.editor(sessionId, 'before-fill')).ok).toBe(true);
    await expect(app.workflow.claimFill(sessionId, app.input.id)).rejects.toThrow('原编辑器');
    expect(await app.claimFromEditor(sessionId)).toMatchObject({
      productId: '11', channelId: '42', before: [image], documentId: 'source-1',
    });
    await expect(app.claimFromEditor(sessionId)).rejects.toThrow();

    const completions = await Promise.all([app.editor(sessionId, 'filled'), app.editor(sessionId, 'filled')]);
    expect(completions.filter(reply => reply.ok)).toHaveLength(expected === 'unknown' ? 0 : 1);
    await vi.waitFor(async () => {
      expect((await request('state')).task?.items[0].status).toBe(expected);
    });
    expect(app.submitCalls()).toHaveLength(count);
    expect(app.tabs.has(app.input.id!)).toBe(true);
    const finished = (await request('state')).task;
    expect(finished?.direct).toBe(direct);

    if (expected === 'review' || expected === 'unknown') {
      await app.workflow.click(app.input);
      expect((await app.panel(true)('state')).task?.id).toBe(finished?.id);
      expect(app.scan).toHaveBeenCalledOnce();
      expect(app.submitCalls()).toHaveLength(count);
    }
  });

  it('runs only the selected products from the fixed draft after a repeated toolbar click', async () => {
    const app = browser({ list: true });
    await app.workflow.click(app.input);
    const request = app.panel();
    const initial = (await request('state')).task;
    expect(initial?.status).toBe('draft');
    expect(initial?.items.map(row => row.productId)).toEqual(['11', '22', '33']);
    expect(app.scan).not.toHaveBeenCalled();

    await app.workflow.click(app.input);
    expect((await app.panel()('state')).task?.id).toBe(initial?.id);
    expect((await request('start', { selected: ['22'] })).ok).toBe(true);
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const [tab, sessionId] = app.scan.mock.calls[0];
    expect(tab.url).toBe(item('22').url);
    expect(tab.id).not.toBe(app.input.id);
    expect((await app.editor(sessionId, 'before-fill')).ok).toBe(true);
    await expect(app.workflow.claimFill(sessionId, app.input.id)).rejects.toThrow('原编辑器');
    expect(await app.claimFromEditor(sessionId)).toMatchObject({ productId: '22', channelId: '42' });
    expect((await app.editor(sessionId, 'filled')).ok).toBe(true);
    await vi.waitFor(async () => {
      expect((await request('state')).task?.items.map(row => row.status)).toEqual(['skipped', 'review', 'skipped']);
    });
    expect(app.scan).toHaveBeenCalledOnce();
    expect(app.submitCalls()).toHaveLength(0);
    expect(app.tabs.get(app.input.id!)?.url).toBe(listUrl);
    expect(app.tabs.get(tab.id!)?.url).toBe(item('22').url);
  });

  it('keeps the in-flight row for manual review and starts no other row until resume', async () => {
    const app = browser({ list: true });
    await app.workflow.click(app.input);
    const request = app.panel();
    expect((await request('start', { selected: ['11', '22'], direct: true })).ok).toBe(true);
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
    await app.workflow.click(app.input);
    const request = app.panel();
    await vi.waitFor(() => expect(app.scan).toHaveBeenCalledOnce());
    const session = app.scan.mock.calls[0][1];
    expect((await request('mode', { direct: true })).ok).toBe(true);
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

  it('rejects a stale draft and requires selecting from the refreshed list', async () => {
    const app = browser({ list: true });
    await app.workflow.click(app.input);
    const stale = app.panel();
    const oldId = (await stale('state')).task?.id;
    app.changeList(['22', '44']);

    expect((await stale('start', { selected: ['11'] })).ok).toBe(false);
    expect(app.scan).not.toHaveBeenCalled();
    await app.workflow.click(app.input);
    const fresh = (await app.panel(true)('state')).task;
    expect(fresh?.id).not.toBe(oldId);
    expect(fresh?.items.map(row => row.productId)).toEqual(['22', '44']);
    expect((await stale('state')).task?.items.map(row => row.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('starts with an inferred shop and blocks fill after a same-URL shop switch', async () => {
    const app = browser({ list: true, url: listUrl.split('?')[0] });
    await app.workflow.click(app.input);
    const request = app.panel();
    expect((await request('start', { selected: ['11', '22'], direct: true })).ok).toBe(true);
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
    expect((await app.panel()('start', { selected: ['11', '22'] })).ok).toBe(true);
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
