import { describe, it, expect } from 'vitest';
import { identifyProduct, startBatch, submissionAllowed, type WorkflowTask } from '../../src/background/workflow-state';

function draft(): WorkflowTask {
  return { id: '1', kind: 'batch', status: 'draft', shop: 'shop', sourceTab: 1, windowId: 1, direct: false, epoch: 'a', items:
    ['11','22'].map(productId => ({ productId, channelId:'44', title:'商品', reason:'', url:'', status:'queued' })) };
}
describe('换图任务提交授权', () => {
  it('只接受精确的卖家编辑页、唯一商品和店铺', () => {
    const url = 'https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?channelId=44&productId=11';
    expect(identifyProduct(url)).toEqual({productId:'11',channelId:'44'});
    for (const candidate of [url.replace('https:', 'http:'), url.replace('csp.', 'www.'), url.replace('product_publish','pop_product_manage'), url+'&productId=22', url.replace('44','')])
      expect(identifyProduct(candidate)).toBeNull();
  });
  it('默认、字符串 true 及未通过核验的商品都不能提交', () => {
    for (const mode of [undefined,'true',false]) {
      const task = draft(); startBatch(task,['11'],mode); task.items[0].status='verifying';
      expect(submissionAllowed(task,task.items[0])).toBe(false);
      expect(task.items[1].status).toBe('skipped');
    }
    const task=draft(); startBatch(task,['11'],true);
    expect(submissionAllowed(task,task.items[0])).toBe(false);
    task.items[0].status='verifying'; expect(submissionAllowed(task,task.items[0])).toBe(true);
    task.items[0].status='submitting'; expect(submissionAllowed(task,task.items[0])).toBe(false);
    expect(()=>startBatch(task,['11'],true)).toThrow();
  });
  it('拒绝空清单或掺入其他商品的清单', () => {
    expect(()=>startBatch(draft(),[],true)).toThrow();
    expect(()=>startBatch(draft(),['11','33'],true)).toThrow();
  });
});
