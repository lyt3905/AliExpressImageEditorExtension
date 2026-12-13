// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkflowSection } from '../../src/options/sections/WorkflowSection';

it('preserves batch selection across polls and starts with the saved mode in Options', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  history.replaceState({}, '', '?id=abc');
  const task = {id:'abc',kind:'batch',shop:'42',status:'draft',direct:false,items:[
    {productId:'1',title:'A',status:'queued',timings:{download:1200,cutout:6400},templateHistoryState:'rotating',templateKey:'three_pose_figure_collage_white@1.0'}, {productId:'2',title:'B',status:'queued'},
  ]};
  const sendMessage = vi.fn(async () => ({ok:true,task}));
  vi.stubGlobal('chrome',{runtime:{sendMessage}});
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const onSingleChange = vi.fn();
  const render = (direct: boolean, savedDirect: boolean) => act(async () => {
    root.render(createElement(WorkflowSection,{active:true,ready:true,direct,savedDirect,onChange,singleDirect:false,onSingleChange}));
  });
  const start = () => container.querySelector<HTMLButtonElement>('button.primary')!;
  try {
    await render(false,false);
    const single = Array.from(container.querySelectorAll('label')).find(label => label.textContent?.includes('单品换图后直接提交'))!;
    await act(async () => { single.querySelector('input')!.click(); });
    expect(onSingleChange).toHaveBeenCalledWith(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(container.textContent).toContain('下载原图 1.2 秒 · 抠图 6.4 秒');
    expect(container.textContent).toContain('再次换图 · 三姿态拼贴（白底）');
    await act(async () => { container.querySelector<HTMLInputElement>('[aria-label="选择商品 1"]')!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(start().textContent).toContain('1');
    await act(async () => { container.querySelector('input')!.click(); });
    expect(onChange).toHaveBeenCalledWith(true);
    await render(true,false);
    expect(start().disabled).toBe(true);
    await render(true,true);
    await act(async () => { start().click(); });
    expect(sendMessage).toHaveBeenCalledWith({type:'workflow-start',id:'abc',selected:['2'],expectedDirect:true});
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
