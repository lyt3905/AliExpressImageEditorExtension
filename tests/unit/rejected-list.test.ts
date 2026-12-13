// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://csp.aliexpress.com/ait/cn_pop/itemManagement/pop_product_manage?channelId=42"}
import { beforeEach, expect, it } from 'vitest';
import { readRejectedPage } from '../../src/content/rejected-list';

const edit = '/ait/cn_pop/item_product/product_publish?productId=1001&channelId=42';
const row = (id: string, control: string) => `<tr data-product-id="${id}"><td data-field="title">商品 ${id}</td><td data-field="reason">相似款</td><td>${control}</td></tr>`;
beforeEach(() => {
  document.body.innerHTML = `<div role="tab" aria-selected="true" aria-controls="results">审核不通过 (99)</div>
    <div id="results"><table><tbody>${row('1001', `<a href="${edit}">编辑</a>`)}${row('1001', '<button>编辑</button>')}${row('1002', '<button>编辑</button>')}</tbody></table></div>
    <div hidden><table>${row('1003','<button>编辑</button>')}</table></div>`;
});
it('reads this page across the fold, de-duplicates IDs and resolves an edit button against the current shop', async () => {
  const result = await readRejectedPage();
  expect(result.ok).toBe(true);
  expect(result.shop).toBe('42');
  expect(result.items.map(item => item.productId)).toEqual(['1001','1002']);
  expect(result.items[1]).toMatchObject({title:'商品 1002',reason:'相似款',channelId:'42',url:location.origin + edit.replace('1001','1002')});
});
it('rejects inactive tabs and conflicting channel or product identity', async () => {
  const tab = document.querySelector('[role=tab]')!;
  tab.setAttribute('aria-selected','false');
  expect((await readRejectedPage()).ok).toBe(false);
  tab.setAttribute('aria-selected','true');
  const link = document.querySelector('a')!;
  for (const href of [edit.replace('42','99'), edit.replace('1001','7500'), 'https://example.org' + edit]) {
    link.href = href;
    expect((await readRejectedPage()).ok).toBe(false);
  }
});

it('reads seller console row keys, accessible full titles and the reason column of the active table', async () => {
  document.body.innerHTML = `<div role="tab" aria-selected="true">审核不通过 (158)</div><div class="ait-table-content"><table>
    <thead><tr><th>商品</th><th>商品分组</th><th>价格</th><th>审核不通过原因</th><th>操作</th></tr></thead>
    <tbody><tr aria-hidden="true" class="ait-table-measure-row"><td></td></tr>
    <tr class="ait-table-row" data-row-key="987"><td><div class="ait-product-card-title" aria-label="完整标题">截…</div></td>
    <td></td><td>10</td><td><a href="?channelId=2001">平台已有较多相似款</a></td><td><button>编辑</button><button>删除</button></td></tr>
    </tbody></table></div>`;
  expect((await readRejectedPage()).items).toEqual([{
    productId:'987',channelId:'42',title:'完整标题',reason:'平台已有较多相似款',url:location.origin + edit.replace('1001','987'),
  }]);
});


it('does not synthesize an edit URL on an unrelated seller console page', async () => {
  const original = location.href;
  try {
    history.replaceState({}, '', '/other?channelId=42');
    expect((await readRejectedPage()).ok).toBe(false);
  } finally { history.replaceState({}, '', original); }
});

it('collects recycled rows and restores the original scroll position', async () => {
  const root = document.getElementById('results')!;
  root.setAttribute('data-virtual-scroll','');
  let top = 80;
  Object.defineProperties(root,{
    clientHeight:{value:100},scrollHeight:{value:260},
    scrollTop:{get:() => top, set:(n: number) => {
      top = Math.min(n,160);
      root.innerHTML = '<table>' + row(String(1001 + Math.floor(top / 80)),'<button>编辑</button>') + '</table>';
    }},
  });
  expect((await readRejectedPage()).items.map(item => item.productId)).toEqual(['1001','1002','1003']);
  expect(top).toBe(80);
});

it('checks store identity without scrolling or reading incidental reason links', async () => {
  const results = document.getElementById('results')!;
  results.setAttribute('data-virtual-scroll','');
  Object.defineProperties(results,{clientHeight:{value:100},scrollHeight:{value:200},scrollTop:{get:() => 3,set:()=>{throw Error('unexpected scroll');}}});
  const link = document.createElement('a');
  link.href = '?channelId=2001';
  link.textContent = '查看原因';
  results.querySelector('td')!.append(link);
  expect(await readRejectedPage(true)).toEqual({ok:true,shop:'42',items:[]});
  const selector = document.createElement('div');
  selector.setAttribute('data-current-channel-id','77');
  document.body.append(selector);
  expect((await readRejectedPage(true)).ok).toBe(false);
  selector.remove();
  results.querySelector<HTMLAnchorElement>('a[href*="product_publish"]')!.href = edit.replace('42','24');
  expect((await readRejectedPage(true)).ok).toBe(false);
});
it('infers a missing store only from verified current-row edit links', async () => {
  const original = location.href;
  try {
    history.replaceState({}, '', location.pathname);
    expect(await readRejectedPage(true)).toEqual({ok:true,shop:'42',items:[]});
    document.querySelector('a')!.textContent='查看原因';
    expect((await readRejectedPage(true)).ok).toBe(false);
  } finally { history.replaceState({}, '', original); }
});

it('uses only product-row selections for a one-click batch', async () => {
  const rows = document.querySelectorAll('#results tbody tr');
  rows[0].insertAdjacentHTML('beforeend','<td><input type="checkbox" checked></td>');
  rows[2].insertAdjacentHTML('afterbegin','<td class="ait-table-selection-column"><input type="checkbox" checked></td>');
  expect((await readRejectedPage()).selectedIds).toEqual(['1002']);
});

it('continues identity checks when the rejected panel is rerendered or the seller picks a different status', async () => {
  const active = document.querySelector('[role=tab]')!;
  active.textContent = '出售中 (30)';
  active.setAttribute('aria-controls','panel-during-rerender');
  document.getElementById('results')!.remove();
  expect(await readRejectedPage(true)).toEqual({ok:true,shop:'42',items:[]});
  expect((await readRejectedPage()).ok).toBe(false);
  const stale = document.createElement('div');
  stale.hidden = true;
  stale.innerHTML='<select name="channelId"><option selected>999</option></select>';
  document.body.append(stale);
  expect((await readRejectedPage(true)).ok).toBe(true);
  const challenge = document.createElement('iframe');
  challenge.src='https://login.aliexpress.com/login';
  document.body.append(challenge);
  expect((await readRejectedPage(true)).ok).toBe(false);
  challenge.remove();
  const captcha = document.createElement('div');
  captcha.id='captcha';
  document.body.append(captcha);
  expect((await readRejectedPage(true)).ok).toBe(false);
});

it('stops on an active hidden channel binding that conflicts with the still-visible old URL', async () => {
  const channel = document.createElement('input');
  channel.type = 'hidden'; channel.name = 'channelId'; channel.value = '93';
  document.body.append(channel);
  expect((await readRejectedPage(true)).ok).toBe(false);
});

it('checks shop independently of temporary product row keys while the list re-renders', async () => {
  const row = document.querySelector('[data-product-id]')!;
  row.setAttribute('data-product-id','9870');
  expect(await readRejectedPage(true)).toEqual({ok:true,shop:'42',items:[]});
  expect((await readRejectedPage()).ok).toBe(false);
  row.querySelector('a')!.href = edit.replace('42','84');
  expect((await readRejectedPage(true)).ok).toBe(false);
});

it('accepts a channel-less edit link when the active list supplies its shop', async () => {
  const link = document.querySelector('a')!;
  link.href = edit.split('&')[0];
  expect((await readRejectedPage()).items[0].channelId).toBe('42');
  expect(await readRejectedPage(true)).toEqual({ok:true,shop:'42',items:[]});
});
