// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?productId=1&channelId=2"}
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {productAction} from '../../src/content/product-actions';

const before = ['https://cdn.example/a', 'https://cdn.example/b'];
const added = 'https://cdn.example/new';
const run = (action: Parameters<typeof productAction>[0], images = before) => productAction(action, '1', '2', images);
function render(urls: string[]) {
  document.body.innerHTML = '<div class="imageUploadWrap"></div>';
  const area = document.body.firstElementChild!;
  for (const url of urls) {
    const slot = document.createElement('div');
    slot.className = 'sell-o-image-item';
    const img = new Image();
    img.src = url;
    slot.append(img);
    area.append(slot);
  }
}
describe('workflow gallery readback', () => {
  beforeEach(() => {render(before);});
  it('reads occupied slots in order and refuses another product', async () => {
    expect(await run('snapshot')).toEqual({ok:true, images:before});
    expect((await productAction('snapshot','3','2',[])).ok).toBe(false);
  });
  it('recognizes the uploaded image already in first position', async () => {
    render([added,...before]);
    expect(await run('verify')).toEqual({ok:true,images:[added,...before]});
  });
  it('promotes the unique appended image through a page control', async () => {
    render([...before,added]);
    const slot = document.querySelector('.sell-o-image-item:last-child')!;
    const button = document.createElement('button');
    button.textContent = '设为主图';
    Object.defineProperty(button,'getClientRects',{value:()=>[{}]});
    button.onclick = () => slot.parentElement!.prepend(slot);
    slot.append(button);
    expect(await run('verify')).toEqual({ok:true,images:[added,...before]});
  });
  it('waits for a delayed update', async () => {
    setTimeout(()=>render([added,...before]),10);
    expect((await run('verify')).ok).toBe(true);
  });
  it.each([[added,before[1]],[added,added,...before],[added,...[...before].reverse()]])('rejects unexpected images', async (...urls) => {
    render(urls);
    expect((await run('verify')).ok).toBe(false);
  });
  it('allows precisely the deletion recorded by the bridge', async () => {
    Object.assign(window,{aieeDeletedFirst:{productId:'1',channelId:'2',before}});
    render([added,before[1]]);
    expect((await run('verify')).ok).toBe(true);
    await run('snapshot');
    expect((await run('verify')).ok).toBe(false);
  });
  function setupCustoms(configured: boolean) {
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function(this: Element) {
      return (this.isConnected ? [{}] : []) as unknown as DOMRectList;
    });
    const section = document.createElement('section');
    section.innerHTML = '<label>海关监管属性</label><span></span><button>去设置</button>';
    const status = section.querySelector('span')!;
    status.textContent = configured ? '已设置' : '请重新补全并提交海关监管属性';
    const settings = section.querySelector('button')!;
    document.body.append(section);
    const core = {
      findGoToSettingsButton: () => ({button:settings}),
      findNewDrawerConfirmButton: () => ({button:document.querySelector<HTMLButtonElement>('[role=dialog] button')}),
      findSubmitButton: () => document.querySelector<HTMLButtonElement>('#submit'),
    };
    Object.assign(window, {QsdAliExpressQuickConfirm:core});
    return {settings, status};
  }
  it.each([true,false])('confirms only populated customs fields (populated=%s)', async (populated) => {
    const {settings,status} = setupCustoms(false);
    const clicked = vi.fn();
    settings.onclick = () => {
      const drawer = document.createElement('div');
      drawer.setAttribute('role','dialog');
      drawer.innerHTML = '<input><button>确认</button>';
      drawer.querySelector('input')!.value = populated ? '其他人形玩偶' : '';
      drawer.querySelector('button')!.onclick = () => {clicked(); status.textContent = '已设置'; drawer.remove();};
      document.body.append(drawer);
    };
    expect((await run('customs')).ok).toBe(populated);
    expect(clicked).toHaveBeenCalledTimes(populated ? 1 : 0);
  });
  it('recognizes an already configured tag without a settings button', async () => {
    const {settings,status} = setupCustoms(true);
    settings.remove();
    status.className = 'ait-tag';
    expect((await run('customs')).ok).toBe(true);
    const sibling = document.createElement('aside');
    sibling.textContent = '商品标题、图片、属性已发生变更，请重新补全并提交海关监管属性';
    document.body.append(sibling);
    expect((await run('customs')).ok).toBe(false);
  });
  it('reads an AIT selected label while the searchable input is empty', async () => {
    const {settings,status} = setupCustoms(false);
    settings.onclick = () => {
      const drawer = document.createElement('div');
      drawer.className = 'ait-drawer-content';
      drawer.innerHTML = '<div class="ait-select"><span class="ait-select-selection-item">其他人形玩偶</span><input role="combobox"></div><button>确认</button>';
      drawer.querySelector('button')!.onclick = () => {status.textContent = '已设置';drawer.remove();};
      document.body.append(drawer);
    };
    Object.assign(window,{QsdAliExpressQuickConfirm:{
      findGoToSettingsButton:()=>({button:settings}),
      findNewDrawerConfirmButton:()=>({button:document.querySelector('.ait-drawer-content button')}),
    }});
    expect((await run('customs')).ok).toBe(true);
  });
  it('retains a verified page until explicitly submitted and observes a fresh receipt', async () => {
    setupCustoms(true);
    const submit = document.createElement('button');
    submit.id = 'submit';
    const clicked = vi.fn(() => {
      const receipt = document.createElement('div');
      receipt.setAttribute('role','status');
      receipt.textContent = '提交成功';
      document.body.append(receipt);
    });
    submit.onclick = clicked;
    document.body.append(submit);
    expect((await run('customs')).ok).toBe(true);
    expect(clicked).not.toHaveBeenCalled();
    expect(await run('submit')).toEqual({ok:true,submitted:true});
    expect(clicked).toHaveBeenCalledTimes(1);
  });
  it('rejects an unverified gallery before looking for a submit button', async () => {
    const findSubmitButton = vi.fn();
    Object.assign(window,{QsdAliExpressQuickConfirm:{findSubmitButton}});
    expect((await run('submit',[added,...before])).ok).toBe(false);
    expect(findSubmitButton).not.toHaveBeenCalled();
  });
});
