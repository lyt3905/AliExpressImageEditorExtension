import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test, vi } from 'vitest';

const source = readFileSync(new URL('../../public/quick-search/content.js', import.meta.url), 'utf8');

test('selecting page text offers search and copy in the floating bar', async () => {
  const { window } = new JSDOM('<p>手机 壳</p>', { url: 'https://example.com', runScripts: 'outside-only' });
  try {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText } });
    Object.defineProperty(window, 'isSecureContext', { value: true });
    const sendMessage = vi.fn((request, reply) => {
      if (request.type === 'qsd-get-sites') reply({ sites: [{ key: 'douyin', name: '抖音' }] });
    });
    window.chrome = { runtime: { id: 'merged-id', getURL: path => 'chrome-extension://merged-id/' + path, sendMessage } };

    const selection = window.getSelection();
    const range = window.document.createRange();
    range.selectNodeContents(window.document.querySelector('p'));
    range.getClientRects = () => [{ left: 16, right: 100, top: 16, bottom: 32 }];
    window.eval(source);

    async function openBar() {
      selection.addRange(range);
      window.document.dispatchEvent(new window.Event('selectionchange'));
      return await vi.waitFor(() => {
        const host = window.document.querySelector('.qsd-host');
        expect(host).toBeTruthy();
        return host.shadowRoot;
      });
    }

    const search = await openBar();
    search.querySelector('.qsd-btn-douyin').click();
    expect(sendMessage.mock.calls.map(([message]) => message)).toEqual([
      { type: 'qsd-get-sites' },
      { type: 'qsd-open', site: 'douyin', query: '手机 壳' },
    ]);
    expect(window.document.querySelector('.qsd-host')).toBeNull();

    const copy = await openBar();
    copy.querySelector('.qsd-btn-copy').click();
    expect(writeText).toHaveBeenCalledWith('手机 壳');
    await vi.waitFor(() => expect(copy.querySelector('.qsd-btn-copy').textContent).toBe('已复制'));
  } finally {
    window.close();
  }
});
