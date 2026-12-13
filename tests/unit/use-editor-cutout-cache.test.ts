// @vitest-environment jsdom
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEditorSession, type EditorSessionState } from '../../src/editor/state/use-editor-session';
import { createEditorState, createLayerFromMaterial, editorReducer } from '../../src/editor/state/editor-reducer';
import type { EditorMaterial } from '../../src/shared/types';
import { createComposeCache } from '../../src/services/compose-cache';
import { getBlob, putBlob, putSession, resetDatabaseCache } from '../../src/services/indexed-db';

const { remoteCutout } = vi.hoisted(() => ({remoteCutout: vi.fn()}));
vi.mock('../../src/services/cutout-client', () => ({
  HttpCutoutClient: class {
    baseUrl = 'https://cutout.example';
    authenticatedUsername = async () => 'shop-admin';
    cutout = remoteCutout;
  },
}));
vi.mock('../../src/services/settings', () => ({
  loadSettings: async () => ({serverUrl: 'https://cutout.example', username: ''}),
}));
vi.mock('../../src/services/image-size', () => ({
  readBlobSize: async () => ({width: 100, height: 60}),
}));

let root: Root;
let state: EditorSessionState;
const sendMessage = vi.fn(() => new Promise(() => undefined));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('chrome', {storage: {local: {get: async () => ({}), set: async () => {}}}, runtime: {sendMessage}});
  Object.defineProperty(URL, 'createObjectURL', {value: vi.fn(() => 'blob:sample'), configurable: true});
  Object.defineProperty(URL, 'revokeObjectURL', {value: vi.fn(), configurable: true});
  remoteCutout.mockClear().mockImplementation(async () => ({blob: new Blob(['cutout'], {type: 'image/png'})}));
  sendMessage.mockClear();
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetDatabaseCache();
  vi.unstubAllGlobals();
});

function Editor({sessionId}: {sessionId: string}) {
  state = useEditorSession(sessionId);
  return null;
}

async function seed(id: string, bytes: string) {
  const blobId = id + '-source';
  await putBlob(blobId, new Blob([bytes], {type: 'image/jpeg'}));
  await putSession({
    id, createdAt: Date.now(), sourceTabId: 1,
    sourceUrl: 'https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?channelId=42&productId=1',
    imageIds: ['main'],
    images: [{
      id: 'main', index: 0, blobId, url: 'https://example.test/same-url.jpg',
      width: 100, height: 60, selected: true, cutoutStatus: 'idle',
    }],
  });
  return blobId;
}

async function open(id: string, timings: number) {
  await act(async () => root.render(createElement(Editor, {sessionId: id})));
  await act(async () => {
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(timings));
  });
  expect(state.progress).toMatchObject({success: 1, active: 0, waiting: 0});
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: 'workflow-timing', sessionId: id, stage: 'cutout', durationMs: expect.any(Number),
  });
}

it('reuses by authenticated account without a saved username and retains session copies through eviction', async () => {
  await seed('wf-first', 'original');
  await open('wf-first', 1);
  expect(remoteCutout).toHaveBeenCalledOnce();
  expect(state.cachedCutouts).toBe(0);

  const saved = await seed('wf-second', 'original');
  await open('wf-second', 2);
  expect(remoteCutout).toHaveBeenCalledOnce();
  expect(state.cachedCutouts).toBe(1);
  await seed('wf-changed', 'modified');
  await open('wf-changed', 3);
  expect(remoteCutout).toHaveBeenCalledTimes(2);

  await createComposeCache().clear();
  expect(await (await getBlob(saved + '-cutout'))?.text()).toBe('cutout');
  await seed('wf-after-clear', 'original');
  await open('wf-after-clear', 4);
  expect(remoteCutout).toHaveBeenCalledTimes(3);
});


it('places pasted cutouts once, including a failed image after retry, and leaves picker uploads in the tray', async () => {
  await seed('wf-clipboard', 'existing');
  await open('wf-clipboard', 1);
  const makeFile = (name:string) => new NodeFile([name],name + '.png',{type:'image/png'}) as unknown as File;
  let canvas = createEditorState();
  const place = vi.fn((material: EditorMaterial) => {
    canvas = editorReducer(canvas,{type:'ADD_LAYER',layer:createLayerFromMaterial(material)});
  });
  remoteCutout.mockRejectedValueOnce(Error('offline'));
  let failedId = '';
  await act(async () => {
    const first = await state.addUploadedImages([makeFile('retry')],place);
    failedId = first!.added[0].id;
  });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(state.statusByImageId[failedId]?.status).toBe('failed');
  });
  expect(place).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([
      state.addUploadedImages([makeFile('paste-a'), makeFile('paste-b')],place),
      state.addUploadedImages([makeFile('picker')]),
    ]);
    state.retryCutout(failedId);
    await vi.waitFor(() => expect(place).toHaveBeenCalledTimes(3));
  });
  const layers = canvas.history.present.layers;
  expect(layers).toHaveLength(3);
  expect(layers.every(layer => layer.kind === 'cutout' && layer.x === 400 && layer.y === 400)).toBe(true);
  expect(canvas.selectedLayerId).toBe(layers[2].id);
  expect(editorReducer(canvas,{type:'UNDO'}).history.present.layers).toHaveLength(2);
  const placed = place.mock.calls.map(([material]) => material);
  expect(placed.every(material => material.kind === 'cutout')).toBe(true);
  expect(placed.map(material => material.label).sort()).toEqual(['paste-a.png','paste-b.png','retry.png']);
});
