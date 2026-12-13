import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { registerQuickSearchAndAutoItem } from '../../src/background/quick-search-autoitem';

const manifest = JSON.parse(readFileSync(new URL('../../public/manifest.json', import.meta.url), 'utf8'));

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const onMessage = { addListener: vi.fn() };
  const onConnect = { addListener: vi.fn() };
  const native = { onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  const connectNative = vi.fn(() => native);
  const create = vi.fn(() => Promise.resolve({}));
  vi.stubGlobal('chrome', { runtime: { id: 'merged-id', onMessage, onConnect, connectNative }, tabs: { create } });
  registerQuickSearchAndAutoItem();
  return { receive: onMessage.addListener.mock.calls[0][0], connect: onConnect.addListener.mock.calls[0][0], connectNative, create };
}

test('the manifest loads only floating search globally and scopes the other migrated scripts', () => {
  expect(manifest.permissions).toContain('nativeMessaging');
  expect(manifest.permissions).not.toContain('contextMenus');
  expect(manifest.action.default_popup).toBeUndefined();
  expect(manifest.content_scripts.find(entry => entry.matches.includes('<all_urls>')).js).toEqual(['quick-search/content.js']);
  expect(manifest.content_scripts.find(entry => entry.js.includes('autoitem/page.js'))).toMatchObject({
    matches: ['https://39.107.244.239/*'],
    js: ['autoitem/flow.js', 'autoitem/image-audit.js', 'autoitem/page.js'],
  });
  expect(JSON.stringify(manifest.content_scripts)).not.toContain('captcha');
});

test('floating search lists the original sites and opens only configured searches for this extension', async () => {
  const { receive, create } = setup();
  const send = vi.fn();
  receive({ type: 'qsd-get-sites' }, { id: 'merged-id' }, send);
  expect(send.mock.calls[0][0].sites.map(site => site.key)).toEqual(['taobao', 'xianyu', 'bilibili', 'douyin', 'baidu']);
  receive({ type: 'PING', requestId: 'ping' }, { id: 'merged-id' }, send);
  expect(send).toHaveBeenCalledTimes(1);
  receive({ type: 'qsd-open', site: 'taobao', query: 'word' }, { id: 'other' }, send);
  receive({ type: 'qsd-open', site: 'other', query: 'word' }, { id: 'merged-id' }, send);
  expect(create).not.toHaveBeenCalled();
  receive({ type: 'qsd-open', site: 'taobao', query: ' 手机 壳 ' }, { id: 'merged-id' }, send);
  expect(create).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith({ url: 'https://s.taobao.com/search?q=' + encodeURIComponent('手机 壳') });
});

test('the native host opens only for AutoItem on the top-level product management page', () => {
  const { connect, connectNative } = setup();
  const origin = 'https://39.107.244.239';
  function port(name, url, frameId = 0) {
    return { name, sender: { id: 'merged-id', url, origin, frameId }, disconnect: vi.fn(), onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  }
  const unrelated = port('other', origin + '/products');
  const wrongPage = port('autoitem-submit', origin + '/shops');
  const iframe = port('autoitem-submit', origin + '/products', 1);
  const wrongOrigin = port('autoitem-submit', 'https://example.com/products');
  const valid = port('autoitem-submit', origin + '/products?status=DONE');
  for (const candidate of [unrelated, wrongPage, iframe, wrongOrigin, valid]) connect(candidate);
  expect(unrelated.disconnect).not.toHaveBeenCalled();
  expect(wrongPage.disconnect).toHaveBeenCalledOnce();
  expect(iframe.disconnect).toHaveBeenCalledOnce();
  expect(wrongOrigin.disconnect).toHaveBeenCalledOnce();
  expect(connectNative).toHaveBeenCalledOnce();
  expect(connectNative).toHaveBeenCalledWith('com.autoitem.shop_submit');
});
