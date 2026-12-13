// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?productId=1&channelId=2"}
import {expect, it, vi} from 'vitest';
import {installTaskPanel} from '../../src/shared/task-panel';
import {LIST_PATH} from '../../src/shared/workflow-panel';

it('defaults to the upper left only on a seller product page', async () => {
  const panel = {id:'job',status:'running',total:1,queued:1,done:0,submitted:0,review:0,skipped:0,failures:[]};
  const attach = vi.spyOn(Element.prototype,'attachShadow');
  vi.stubGlobal('chrome',{
    runtime:{id:'test',getURL:()=>'chrome-extension://test/editor/index.html?',sendMessage:async () => ({ok:true,panel})},
    storage:{onChanged:{addListener:vi.fn()}},
  });
  vi.useFakeTimers();
  const original = location.href;
  try {
    installTaskPanel();
    await vi.advanceTimersByTimeAsync(0);
    const host = document.querySelector('aiee-task-panel')!;
    const root = attach.mock.results[0].value as ShadowRoot;
    expect(root.querySelector('[role=alert]')?.textContent).toBe('');
    expect(root.querySelector('header strong')?.textContent).toContain('处理中');
    expect(host.hasAttribute('data-product')).toBe(true);
    history.replaceState(null,'',LIST_PATH);
    window.dispatchEvent(new Event('pageshow'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.hasAttribute('data-product')).toBe(false);
    host.remove();
  } finally {
    history.replaceState(null,'',original);
    attach.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
