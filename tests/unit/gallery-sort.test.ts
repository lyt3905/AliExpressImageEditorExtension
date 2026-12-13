// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?productId=1&channelId=2"}
import { afterEach, expect, it, vi } from 'vitest';
import { productAction } from '../../src/content/product-actions';

const originals = ['a','b','c','d','e'].map(s => 'https://cdn.example/' + s);
const added = 'https://cdn.example/new';
function setup() {
  vi.useFakeTimers();
  vi.stubGlobal('DataTransfer', class {});
  vi.stubGlobal('DragEvent', class extends MouseEvent {
    dataTransfer: DataTransfer | null;
    constructor(type: string, options: DragEventInit) { super(type, options); this.dataTransfer = options.dataTransfer ?? null; }
  });
  document.body.innerHTML = '<div class="imageUploadWrap"></div>';
  const area = document.body.firstElementChild!;
  for (const url of [...originals,added]) {
    const slot = document.createElement('div');
    slot.className = 'sell-o-image-item';
    slot.draggable = true;
    slot.innerHTML = '<div class="sell-o-image-item-preview"><div class="image-card"><img></div><span class="tool move-left"></span></div>';
    slot.querySelector('img')!.src = url;
    area.append(slot);
  }
  const source = area.lastElementChild!;
  const target = area.firstElementChild!;
  return {area, source, target, left:source.querySelector<HTMLElement>('.move-left')!};
}
afterEach(() => {vi.unstubAllGlobals();vi.useRealTimers();});
it('falls back to one native gallery drag when the hover tool ignores a click, then reads the whole order', async () => {
  const {area,source,target,left} = setup();
  const click = vi.fn(), start = vi.fn(), drop = vi.fn(() => area.prepend(source));
  left.onclick = click;
  source.addEventListener('dragstart',start);
  target.addEventListener('drop',drop);
  const result = productAction('verify','1','2',originals);
  await vi.runAllTimersAsync();
  expect(await result).toEqual({ok:true,images:[added,...originals]});
  expect(click).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  expect(drop).toHaveBeenCalledTimes(1);
});
it('never drags after a click changes an unrelated pair of original images', async () => {
  const {area,source,left} = setup();
  const drag = vi.fn();
  left.onclick = () => area.prepend(area.children[1]);
  source.addEventListener('dragstart',drag);
  const result = productAction('verify','1','2',originals);
  await vi.runAllTimersAsync();
  expect((await result).ok).toBe(false);
  expect(drag).not.toHaveBeenCalled();
});

it('reveals hover-mounted controls before selecting a drag strategy', async () => {
  const {area,source,left} = setup();
  left.remove();
  const activate = vi.fn(() => source.append(left));
  source.addEventListener('mouseover',activate);
  const drag = vi.fn();
  source.addEventListener('dragstart',drag);
  left.onclick = () => { area.prepend(source); };
  const run = productAction('verify','1','2',originals);
  await vi.runAllTimersAsync();
  expect((await run).ok).toBe(true);
  expect(activate).toHaveBeenCalled();
  expect(drag).not.toHaveBeenCalled();
});
it('omits further drop operations if dragenter already committed the final order', async () => {
  const {area,source,target} = setup();
  target.addEventListener('dragenter',()=>area.prepend(source));
  const drop = vi.fn();
  target.addEventListener('drop',drop);
  const run = productAction('verify','1','2',originals);
  await vi.runAllTimersAsync();
  expect((await run).ok).toBe(true);
  expect(drop).not.toHaveBeenCalled();
});
it('does not verify a transient first slot that reverts after drop', async () => {
  const {area,source,target} = setup();
  target.addEventListener('drop',() => {
    area.prepend(source);
    setTimeout(()=>area.append(source),30);
  });
  const run = productAction('verify','1','2',originals);
  await vi.runAllTimersAsync();
  expect((await run).ok).toBe(false);
});
