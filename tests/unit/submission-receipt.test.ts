import { expect, it } from 'vitest';
import { isReceiptTab, recoverReceipts } from '../../src/background/submission-receipt';
import type { WorkItem } from '../../src/background/workflow-state';

const url = 'https://csp.aliexpress.com/ait/cn_pop/itemPublish/publish_success?isBindCar=0&productId=123&lang=zh&channelId=42';
const tab = {id:9,url,status:'complete',title:'提交商品基础信息成功'} as chrome.tabs.Tab;
const item:WorkItem = {tabId:9,status:'unknown',channelId:'42',productId:'123',url:'',title:'',reason:'',fillClaimed:true};

it('requires the original tab and an unambiguous seller receipt', () => {
  expect(isReceiptTab(tab,item)).toBe(true);
  for (const patch of [
    {id:8}, {title:'商品发布'}, {pendingUrl:url}, {url:url.replace('42','41')},
    {url:url.replace('123','124')}, {url:url+'&productId=123'}, {url:url+'&channelId=42'},
    {url:url.replace('csp.aliexpress.com','example.com')}, {url:url.replace('publish_success','publish_error')},
  ]) expect(isReceiptTab({...tab,...patch},item)).toBe(false);
});

it('never recovers skipped, closed or expired attempts',async () => {
  const recent = {...item,progressAt:Date.now()};
  expect(await recoverReceipts([{...recent,skippedByUser:true},{...recent,tabId:undefined},
    {...recent,status:'manual'},{...recent,progressAt:Date.now()-86400001}])).toEqual([]);
});
