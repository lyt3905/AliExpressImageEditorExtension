// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('keeps draft choices across refresh and sends the exact selection with explicit submission mode', async () => {
  vi.useFakeTimers();
  const fixture = (file: string) => readFileSync('public/workflow/' + file,'utf8');
  document.body.innerHTML = new DOMParser().parseFromString(fixture('index.html'),'text/html').body.innerHTML;
  history.replaceState({}, '', '?id=abc');
  const task = {id:'abc',kind:'batch',shop:'42',status:'draft',direct:false,items:[
    {productId:'1',title:'A',status:'queued'}, {productId:'2',title:'B',status:'queued'},
  ]};
  const sendMessage = vi.fn(async () => ({ok:true, task}));
  vi.stubGlobal('chrome',{runtime:{sendMessage}});
  new Function(fixture('panel.js'))();
  await vi.advanceTimersByTimeAsync(10);
  document.querySelector<HTMLInputElement>('[data-product-id="1"] input')!.click();
  document.querySelector<HTMLInputElement>('#direct')!.click();
  await vi.advanceTimersByTimeAsync(2400);
  expect(document.querySelector<HTMLInputElement>('[data-product-id="1"] input')!.checked).toBe(false);
  document.querySelector<HTMLButtonElement>('#start')!.click();
  expect(sendMessage).toHaveBeenCalledWith({type:'workflow-start',id:'abc',selected:['2'],direct:true});
});
