const SEARCH_SITES = [
  { key: 'taobao', name: '淘宝', url: 'https://s.taobao.com/search?q=' },
  { key: 'xianyu', name: '闲鱼', url: 'https://www.goofish.com/search?q=' },
  { key: 'bilibili', name: 'B站', url: 'https://search.bilibili.com/all?keyword=' },
  { key: 'douyin', name: '抖音', url: 'https://www.douyin.com/search/' },
  { key: 'baidu', name: '百度', url: 'https://www.baidu.com/s?wd=' },
];

const AUTOITEM_ORIGIN = 'https://39.107.244.239';
const AUTOITEM_HOST = 'com.autoitem.shop_submit';
const AUTOITEM_CONNECTION_ERROR = '本地连接器未安装或连接已中断。请检查连接器及本地运行日志。';

function isAutoItemPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  if (sender?.id !== chrome.runtime.id || sender.origin !== AUTOITEM_ORIGIN ||
      sender.frameId !== 0 || !sender.url) return false;

  try {
    const url = new URL(sender.url);
    return url.origin === AUTOITEM_ORIGIN && url.pathname === '/products';
  } catch {
    return false;
  }
}

function connectAutoItem(port: chrome.runtime.Port): void {
  if (port.name !== 'autoitem-submit') return;
  if (!isAutoItemPage(port.sender)) {
    port.disconnect();
    return;
  }

  const native = chrome.runtime.connectNative(AUTOITEM_HOST);
  let pageConnected = true;
  let hostConnected = true;

  native.onMessage.addListener(message => {
    if (pageConnected) port.postMessage(message);
  });
  native.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError;
    hostConnected = false;
    if (!pageConnected) return;
    if (error) port.postMessage({ type: 'error', message: AUTOITEM_CONNECTION_ERROR });
    port.disconnect();
  });

  port.onMessage.addListener(message => {
    if (hostConnected) native.postMessage(message);
  });
  port.onDisconnect.addListener(() => {
    pageConnected = false;
    if (hostConnected) native.disconnect();
  });
}

export function registerQuickSearchAndAutoItem(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return;
    const request = message as { type?: unknown; site?: unknown; query?: unknown };

    if (request.type === 'qsd-get-sites') {
      respond({ sites: SEARCH_SITES.map(({ key, name }) => ({ key, name })) });
      return;
    }

    if (request.type !== 'qsd-open') return;
    const site = SEARCH_SITES.find(({ key }) => key === request.site);
    const query = typeof request.query === 'string' ? request.query.trim() : '';
    if (!site || !query) {
      respond({ ok: false });
      return;
    }

    try {
      void chrome.tabs.create({ url: site.url + encodeURIComponent(query) }).then(
        () => respond({ ok: true }),
        () => respond({ ok: false }),
      );
    } catch {
      respond({ ok: false });
      return;
    }
    return true;
  });

  chrome.runtime.onConnect.addListener(connectAutoItem);
}
