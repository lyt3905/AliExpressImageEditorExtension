import { expect, it, vi } from 'vitest';
import { askVisionWithFallback } from '../../src/services/vision-endpoints';
import { parseAdjustments, reviewSubjectScales } from '../../src/services/composition/subject-scale-review';
import type { CompositionPlan } from '../../src/services/composition/planner';

vi.mock('../../src/services/vision-endpoints', () => ({askVisionWithFallback:vi.fn()}));

it('reviews one rendered image and changes individual layer sizes about their current centres', async () => {
  const image = {slotId:'hero', x:280,y:420,scale:2,sourceWidth:80,sourceHeight:120};
  const background = {...image, decorative:true};
  const plan = {canvas:{width:800,height:800},images:[image,{...image,slotId:'box'},background]} as CompositionPlan;
  vi.mocked(askVisionWithFallback).mockResolvedValue({json:{adjustments:[
    {id:'2',percent:-10,reason:'包装过大'},{id:'1',percent:15,reason:'主体偏小'},
  ]}} as Awaited<ReturnType<typeof askVisionWithFallback>>);
  const result = await reviewSubjectScales(plan, 'data:image/png;base64,fixture', []);
  expect(vi.mocked(askVisionWithFallback).mock.calls[0][0].images).toEqual([{label:'当前合成主图',dataUrl:'data:image/png;base64,fixture'}]);
  expect(result.plan.images.map(i=>i.scale)).toEqual([2.3,1.8,2]);
  expect(result.plan.images[0]).toMatchObject({x:280,y:420});
  expect(result.plan.images[2]).toBe(background);
  expect(result.note).toContain('放大15%');
  expect(parseAdjustments({adjustments:[{id:'1',percent:0,reason:'合适'}]},['1']).size).toBe(1);
  expect(()=>parseAdjustments({adjustments:[{id:'other',percent:10,reason:'x'}]},['1'])).toThrow();
  expect(()=>parseAdjustments({adjustments:[]},['1'])).toThrow();
});
