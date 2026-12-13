// @vitest-environment jsdom
import { act, createElement } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../src/editor/App';
import * as brandStore from '../../src/services/brand-store';
import { DEFAULT_TEMPLATE_KEY } from '../../src/services/composition/templates';
import { opaqueProfile } from '../../src/services/composition/alpha';
import { STORAGE_KEYS } from '../../src/shared/constants';
import type { EditorLayer } from '../../src/shared/types';

const geometry = vi.hoisted(() => vi.fn());
const stage = vi.hoisted(() => vi.fn((_props:{layers:EditorLayer[]}) => null));
vi.mock('../../src/editor/components/EditorStage', () => ({EditorStage:stage}));
vi.mock('../../src/services/brand-catalog/silent-sync', () => ({claimSilentSyncAttempt:() => false}));
vi.mock('../../src/services/indexed-db', () => ({getBlob:async () => new Blob(['test']),putBlob:async () => {}}));
vi.mock('../../src/services/image-thumbnail', () => ({blobToThumbnailDataUrl:async () => 'test'}));
vi.mock('../../src/services/composition/alpha-probe', () => ({
  createAlphaProbeCache:() => ({probe:async () => opaqueProfile(120,200)}),
}));
vi.mock('../../src/services/composition/vision-binder', () => ({
  selectVisionCandidates:() => [], bindMaterialsWithVision:vi.fn(),
}));
vi.mock('../../src/services/composition/geometry-decision', async importOriginal => ({
  ...await importOriginal<object>(), requestGeometryDecision:geometry,
}));
vi.mock('../../src/editor/state/use-watermark', () => ({useWatermark:() => ({options:[]})}));
vi.mock('../../src/editor/state/use-editor-session', () => {
  const data = {
    session:{productCode:'MX-43', productTitle:'NewAge MX-43', images:[]}, initialDocument:{layers:[]},
    materials:[{id:'h',imageId:'a',blobId:'b',kind:'cutout',width:120,height:200,url:'test',label:'商品正面图'}],
    progress:{total:1,success:1,failed:0,active:0,waiting:0}, statusByImageId:{}, cachedCutouts:1,
  };
  return {useEditorSession:() => data};
});

let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('waits for the workbench catalog and refuses a stale bundled workflow choice', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('Blob',NodeBlob);
  vi.stubGlobal('crypto',webcrypto);
  history.replaceState(null,'','/editor/index.html?session=wf-test&workflow=1');
  const storage = {get:async () => ({}),set:async () => {}};
  const listeners = {addListener:vi.fn(),removeListener:vi.fn()};
  const sendMessage = vi.fn(async ({type}:{type:string}) =>
    type === 'workflow-template' ? {ok:true,templateKey:DEFAULT_TEMPLATE_KEY} : {ok:true});
  vi.stubGlobal('chrome',{storage:{local:storage,session:storage,onChanged:listeners},
    tabs:{getCurrent:async () => ({id:1})}, runtime:{onMessage:listeners,sendMessage}});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  let reply!: (response:Response) => void;
  const pending = new Promise<Response>(resolve => {reply=resolve;});
  vi.stubGlobal('fetch',async () => (await pending).clone());
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(createElement(App)));
  expect(sendMessage.mock.calls.map(([m]) => m.type)).not.toContain('workflow-template');
  await act(async () => reply(Response.json({success:true,data:{owner:'alice',templates:[],catalogTemplates:[]}})));
  expect(geometry).not.toHaveBeenCalled();
  expect(sendMessage.mock.calls.map(([m]) => m.type)).toContain('workflow-error');
  expect(host.querySelectorAll('.compose-select option:not(:disabled)')).toHaveLength(0);
  expect(host.querySelector<HTMLButtonElement>('.compose-button')?.disabled).toBe(true);
});

async function startWorkflow() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  history.replaceState(null,'','/editor/index.html?session=wf-test&workflow=1');
  const storage = {get:async () => ({[STORAGE_KEYS.coverTemplatesSignedOut]:true}),set:async () => {}};
  const listeners = {addListener:vi.fn(),removeListener:vi.fn()};
  let acknowledge!: () => void;
  const handoff = new Promise<void>(resolve => { acknowledge = resolve; });
  const sendMessage = vi.fn(async ({type}:{type:string}) => {
    if (type === 'workflow-open-manual') await handoff;
    return type === 'workflow-template' ? {ok:true,templateKey:DEFAULT_TEMPLATE_KEY} : {ok:true};
  });
  vi.stubGlobal('chrome',{
    storage:{local:storage,session:storage,onChanged:listeners},
    tabs:{getCurrent:async () => ({id:1})}, runtime:{onMessage:listeners,sendMessage},
  });
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  let release!: () => void;
  geometry.mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
  const host = document.createElement('div');
  root = createRoot(host);
  const button = (name:string) => [...host.querySelectorAll('button')].find(el => el.textContent === name)!;
  const layers = () => stage.mock.lastCall![0].layers;
  await act(async () => root.render(createElement(App)));
  expect(geometry).toHaveBeenCalledOnce();
  return {host,button,layers,release,acknowledge,sendMessage};
}

it('keeps the logo loaded while automatic composition is pending and proceeds to export', async () => {
  vi.spyOn(brandStore,'listBrands').mockResolvedValue([{
    id:'newage',name:'NewAge',keywords:['NewAge'],logoBlobId:'logo',width:200,height:80,createdAt:1,
  }]);
  let deliver!: (blob:Blob) => void;
  vi.spyOn(brandStore,'loadBrandLogo').mockReturnValue(new Promise(resolve => {deliver=resolve;}));
  vi.stubGlobal('URL',class extends URL { static createObjectURL() {return 'blob:logo';} });
  vi.stubGlobal('Image',class { onload?:()=>void; set src(_url:string) {queueMicrotask(()=>this.onload?.());} });
  const {layers,release,sendMessage} = await startWorkflow();
  const logos = () => layers().filter(layer => layer.kind === 'brand');
  expect(logos()).toHaveLength(0);
  await act(async () => deliver(new Blob(['NewAge'])));
  const before = logos();
  expect(before).toHaveLength(1);
  await act(async () => release());
  expect(layers().some(layer => layer.kind === 'cutout')).toBe(true);
  expect(logos()).toEqual(before);
  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({type:'workflow-preparation',phase:'export'}));
});

it.each([false,true])('keeps the same canvas after takeover, subsequent manual edit = %s', async edit => {
  const {host,button,layers,release,acknowledge,sendMessage} = await startWorkflow();
  const original = layers();
  expect(original[0]).toMatchObject({kind:'text',text:'MX-43',fontStyle:'bold'});
  await act(async () => button('转为手动编辑').click());
  expect(host.textContent).toContain('已切换至手动编辑');
  await act(async () => acknowledge());
  expect(location.search).toContain('manual=1');
  expect(host.querySelector<HTMLSelectElement>('.compose-select')?.disabled).toBe(false);
  expect(button('回填到商品页').disabled).toBe(false);
  expect(layers()).toBe(original);
  if (edit) await act(async () => button('添加文字').click());
  const beforeResponse = layers();
  await act(async () => release());
  if (edit) expect(layers()).toBe(beforeResponse);
  else expect(layers().some(layer => layer.kind === 'cutout')).toBe(true);
  expect(host.textContent).toContain('复用 1');
  expect(sendMessage.mock.calls.map(([m]) => m.type)).not.toContain('workflow-before-fill');
  await act(async () => button('撤销').click());
  expect(layers()).toEqual(original);
});
