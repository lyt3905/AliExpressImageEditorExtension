// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?productId=1&channelId=2"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { productAction } from '../../src/content/product-actions';

const image = 'https://cdn.example/a.png';
const source = '../../public/aliexpress-quick-confirm-core.js';
const run = () => productAction('customs', '1', '2', [image]);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  await import(/* @vite-ignore */ source);
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function(this: Element) {
    return (this.isConnected && !this.closest('[hidden]') ? [{}] : []) as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 80, height: 32, left: 900, top: 100, right: 980, bottom: 132,
  } as DOMRect);
  document.body.innerHTML =
    '<div class="imageUploadWrap"><div class="sell-o-image-item"><img src="' + image + '"></div></div>' +
    '<section><label>海关监管属性</label><span id="state">未设置</span><button id="settings">去设置</button></section>' +
    '<aside id="notice">商品标题、图片、属性已发生变更，请重新补全并提交海关监管属性</aside>';
});
afterEach(() => vi.useRealTimers());

function fixture() {
  const settings = document.querySelector<HTMLButtonElement>('#settings')!;
  const panel = document.createElement('aside');
  panel.className = 'ait-drawer-content';
  panel.innerHTML = '<header>海关监管属性</header><section><label>类别</label><div><input role="combobox"></div></section>' +
    '<section><label>年龄</label><div><input role="combobox"></div></section><button>确 <span>认</span></button>';
  const confirm = panel.querySelector('button')!;
  const click = vi.fn();
  settings.onclick = () => document.body.append(panel);
  confirm.onclick = click;
  function load(first: string, last: string) {
    panel.querySelectorAll('input').forEach((input, index) => {
      const selected = document.createElement('span');
      selected.title = selected.textContent = index === 0 ? first : last;
      input.before(selected);
    });
  }
  return { settings, panel, click, load };
}

it('waits for each saved React selection and the warning to clear after confirming', async () => {
  const { panel, click, load } = fixture();
  const pending = run();
  await vi.advanceTimersByTimeAsync(250);
  expect(click).not.toHaveBeenCalled();
  load('其他人形玩偶(Other Humanoid Dolls)', '＞12岁(> 12 years old)');
  click.mockImplementation(() => {
    panel.remove();
    document.querySelector('#state')!.textContent = '已设置';
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(click).toHaveBeenCalledOnce();
  let complete = false;
  void pending.then(() => { complete = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(complete).toBe(false);
  document.querySelector('#notice')!.remove();
  await vi.advanceTimersByTimeAsync(200);
  expect(await pending).toEqual({ok: true, images: [image]});
});

it('never confirms a typed query, visible placeholder, or unrelated confirmation control', async () => {
  const { panel, click, load } = fixture();
  const unrelated = document.createElement('button');
  unrelated.textContent = '确认';
  const otherClick = vi.fn();
  unrelated.onclick = otherClick;
  const settings = document.querySelector<HTMLButtonElement>('#settings')!;
  const open = settings.onclick!;
  settings.onclick = event => { open.call(settings, event); document.body.append(unrelated); };
  const result = run();
  load('其他人形玩偶(Other Humanoid Dolls)', '请选择年龄');
  panel.querySelectorAll('input')[1].value = '用户尚未选择的搜索文字';
  await vi.runAllTimersAsync();
  expect((await result).ok).toBe(false);
  expect(click).not.toHaveBeenCalled();
  expect(otherClick).not.toHaveBeenCalled();
});

it('keeps an already configured card as is', async () => {
  const { settings, panel } = fixture();
  const clicked = vi.fn();
  settings.onclick = clicked;
  document.querySelector('#state')!.textContent = '已设置';
  document.querySelector('#notice')!.setAttribute('hidden', '');
  expect(await run()).toEqual({ok: true, images: [image]});
  expect(clicked).not.toHaveBeenCalled();
  expect(panel.isConnected).toBe(false);
});

it('keeps the manual confirmation pending until status is visible, with no submission', async () => {
  const script = '../../public/aliexpress-quick-confirm.js';
  await import(/* @vite-ignore */ script);
  const page = Reflect.get(window, 'QsdAliExpressQuickConfirmPage');
  const controller = page.createController({root: document, view: window});
  const { panel, click, load } = fixture();
  const submit = document.createElement('button');
  submit.textContent = '提交';
  const submitClick = vi.fn();
  submit.onclick = submitClick;
  document.body.append(submit);
  click.mockImplementation(() => {
    panel.remove();
    document.querySelector('#state')!.textContent = '已设置';
  });
  try {
    const pending = controller.runQuickConfirm();
    await vi.advanceTimersByTimeAsync(200);
    expect(click).not.toHaveBeenCalled();
    load('其他人形玩偶(Other Humanoid Dolls)', '＞12岁(> 12 years old)');
    await vi.advanceTimersByTimeAsync(200);
    expect(click).toHaveBeenCalledOnce();
    expect(controller.isRunning).toBe(true);
    document.querySelector('#notice')!.remove();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(controller.message).toBe('操作完成');
    expect(submitClick).not.toHaveBeenCalled();
  } finally {
    controller.dispose();
    page.unmountFloatingButton();
  }
});


it('accepts late-arriving preset values in the open drawer without double confirmation', async () => {
  const {panel, click, load} = fixture();
  const pending = run();
  await vi.advanceTimersByTimeAsync(12000);
  load('其他人形玩偶','＞12岁');
  click.mockImplementation(() => {
    panel.remove();
    document.querySelector('#notice')!.remove();
    document.querySelector('#state')!.textContent = '已设置';
  });
  await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ok:true});
  expect(click).toHaveBeenCalledOnce();
});

it('reports when the open drawer has values but the confirm button is covered', async () => {
  const {click,load} = fixture();
  const hitTest = Object.getOwnPropertyDescriptor(document,'elementFromPoint');
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:() => document.body});
  try {
    const pending = run();
    load('其他人形玩偶','＞12岁');
    await vi.runAllTimersAsync();
    expect((await pending).error).toContain('确认按钮被遮挡');
    expect(click).not.toHaveBeenCalled();
  } finally {
    if (hitTest) Object.defineProperty(document,'elementFromPoint',hitTest);
    else Reflect.deleteProperty(document,'elementFromPoint');
  }
});
