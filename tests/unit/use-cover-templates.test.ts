// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { act, createElement, useReducer } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCoverTemplates } from '../../src/editor/state/use-cover-templates';
import { useArtworkAccess } from '../../src/editor/state/use-artwork-access';
import { createEditorState, createTextLayer, editorReducer, type EditorAction, type EditorState } from '../../src/editor/state/editor-reducer';
import { clearCredentials, saveCredentials } from '../../src/services/settings';
import { STORAGE_KEYS } from '../../src/shared/constants';
import source from '../../src/services/composition/templates/hero_closeup_package_backdrop.v1.4.json';

let root: Root;
let catalog: ReturnType<typeof useCoverTemplates>;
let storage: Record<string, unknown>;
let owner: string;
let enabled: boolean;
let changes: Set<(v: Record<string, chrome.storage.StorageChange>, scope:string) => void>;
let editor: EditorState;
let dispatch: React.Dispatch<EditorAction>;
let access: ReturnType<typeof useArtworkAccess>;
function Host({workflow = false}: {workflow?:boolean}) {
  catalog = useCoverTemplates(!workflow);
  [editor,dispatch] = useReducer(editorReducer, undefined, () => createEditorState());
  access = useArtworkAccess(editor, dispatch, catalog.directory);
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('crypto', webcrypto);
  root = createRoot(document.createElement('div'));
  owner = 'alice';
  enabled = true;
  storage = {[STORAGE_KEYS.settings]:{serverUrl:'https://workbench.example', username:owner}};
  changes = new Set();
  const area = (scope:string) => ({
    async get(key:string) {return {[key]:storage[key]};},
    async set(update:Record<string,unknown>) {
      const events = Object.fromEntries(Object.entries(update).map(([k,v]) => [k,{oldValue:storage[k],newValue:v}]));
      Object.assign(storage, update);
      changes.forEach(fn => fn(events, scope));
    },
    async remove(key:string) {
      const oldValue = storage[key]; delete storage[key];
      if (oldValue !== undefined) changes.forEach(fn => fn({[key]:{oldValue}}, scope));
    },
  });
  vi.stubGlobal('chrome', {storage:{local:area('local'), session:area('session'),
    onChanged:{addListener:(fn:never) => changes.add(fn), removeListener:(fn:never) => changes.delete(fn)}}});
  vi.stubGlobal('fetch', async () => Response.json({success:true, data:{owner,templates:[
    {id:7, name:owner+' 的模板', scope:'USER', enabled, version:1, definition:source, formatSupported:true}]}}));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

async function waitForTemplate(name:string) {
  await act(async () => {await catalog.refresh();});
  return catalog.options.find(row => row.title === name)!.key;
}

const managed = {id:8, name:'工作台主图', scope:'GLOBAL', managed:true, enabled:true, version:1,
  definition:{...source, version:'1.5', status:'draft'}, formatSupported:true};

it.each([true,false])('uses only the current managed catalog, including workflow = %s', async workflow => {
  let records = [managed, {...managed, id:9, name:'停用', enabled:false}, {...managed, id:10, managed:false}];
  vi.stubGlobal('fetch', async () => Response.json({success:true, data:{owner, catalogTemplates:records, templates:[
    {...managed, scope:'USER', name:'我的同款'}]}}));
  await act(async () => root.render(createElement(Host, {workflow})));
  await act(async () => {await catalog.refresh();});
  const key = 'hero_closeup_package_backdrop@1.5';
  expect(catalog.options.map(o => o.title)).toEqual(workflow ? ['工作台主图'] : ['工作台主图','我的同款']);
  expect(catalog.templateKey).toBe(key);
  expect(catalog.active).toBeUndefined();
  expect(catalog.parse(key).template).toMatchObject({status:'draft',publicSingleLineText:true});
  expect(catalog.parse('hero_closeup_package_backdrop@1.4').template).toBeNull();
  const run = catalog.authorizeSelection;
  records = [{...managed, name:'已改名', definition:{...managed.definition, status:'active'}}];
  await act(async () => {expect(await run()).toBe(false);});
  expect(catalog.options[0].title).toBe('已改名');
  expect(catalog.parse(key).template?.status).toBe('active');
  records = [];
  await act(async () => {expect(await catalog.authorizeSelection()).toBe(false);});
  expect(catalog.templateKey).toBe('');
  expect(catalog.parse(key).template).toBeNull();
  act(() => catalog.select(key));
  expect(catalog.templateKey).toBe('');
  records = [managed];
  await act(async () => {await catalog.refresh();});
  expect(catalog.templateKey).toBe(key);
  await act(async () => {expect(await run()).toBe(false);});
  await act(async () => {expect(await catalog.authorizeSelection()).toBe(true);});
});

it('keeps a managed empty catalog closed across network errors and editor reloads', async () => {
  vi.stubGlobal('fetch', async () => Response.json({success:true, data:{owner, catalogTemplates:[], templates:[]}}));
  await act(async () => root.render(createElement(Host)));
  await act(async () => {await catalog.refresh();});
  expect(catalog.options).toEqual([]);
  vi.stubGlobal('fetch', async () => {throw Error('offline');});
  await act(async () => {await catalog.refresh();});
  expect(catalog.options).toEqual([]);
  await act(async () => root.render(createElement(Host, {key:'reopen'})));
  await act(async () => {await catalog.refresh();});
  expect(catalog.options).toEqual([]);
  expect(catalog.error).toBeTruthy();
});

it('hides bundled defaults until the first reply and keeps standalone use with an old server', async () => {
  let reply!: (response:Response) => void;
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => {reply=resolve;}));
  await act(async () => root.render(createElement(Host)));
  expect(catalog.options).toEqual([]);
  await act(async () => reply(Response.json({success:true, data:{owner, templates:[]}})));
  expect(catalog.templateKey).toBe('hero_closeup_package_backdrop@1.5');
  expect(catalog.options.length).toBeGreaterThan(1);
});

it('clears a private choice on logout, including when the old cookie still works, and gives a new account its own record key', async () => {
  await act(async () => root.render(createElement(Host)));
  const key = await waitForTemplate('alice 的模板');
  act(() => catalog.select(key));
  const authorizeAlice = catalog.authorizeSelection;
  expect(catalog.templateKey).toBe(key);
  await act(async () => clearCredentials());
  await act(async () => {await catalog.refresh();});
  expect(catalog.options.map(row => row.title)).not.toContain('alice 的模板');
  expect(catalog.templateKey).not.toBe(key);
  await act(async () => {expect(await authorizeAlice()).toBe(false);});
  owner = 'bob';
  await act(async () => {
    await chrome.storage.local.set({[STORAGE_KEYS.settings]:{serverUrl:'https://workbench.example', username:owner}});
    await saveCredentials({serverUrl:'https://workbench.example', username:owner, password:'test-only'}, true);
  });
  const bob = await waitForTemplate('bob 的模板');
  expect(bob).not.toBe(key);
  act(() => catalog.select(key));
  expect(catalog.templateKey).not.toBe(key);
  act(() => catalog.select(bob));
  await act(async () => {expect(await catalog.authorizeSelection()).toBe(true);});
});

it('a later refresh removes disabled selections and rejects an already running generation', async () => {
  await act(async () => root.render(createElement(Host)));
  const key = await waitForTemplate('alice 的模板');
  act(() => catalog.select(key));
  const run = catalog.authorizeSelection;
  enabled = false;
  await act(async () => {expect(await run()).toBe(false);});
  expect(catalog.templateKey).not.toBe(key);
  expect(catalog.options.find(option => option.key === key)).toBeUndefined();
});

it.each(['logout','account switch'])('revokes private pixels, edits and redo history on %s while keeping the public draft', async change => {
  await act(async () => root.render(createElement(Host)));
  const key = await waitForTemplate('alice 的模板');
  const manual = {...createTextLayer(),text:'公众草稿'};
  const privateLayer = {...createTextLayer(),text:'私有成品内容'};
  act(() => dispatch({type:'ADD_LAYER',layer:manual}));
  const publicHistory = editor.history;
  const publicCacheWrite = access.canCache;
  act(() => catalog.select(key));
  act(() => dispatch({type:'APPLY_PLAN',layers:[privateLayer],privateEntry:catalog.active}));
  act(() => dispatch({type:'ADD_LAYER',layer:{...createTextLayer(),text:'只保留在私有编辑器内'}}));
  expect(access.publicDocument).toEqual(publicHistory.present);
  expect(access.canCache()).toBe(false);
  expect(publicCacheWrite()).toBe(false);
  const pendingDownload = access.authorize;
  await act(async () => {expect(await pendingDownload()).toBe(true);});
  // Changing only the picker must not make this document public.
  act(() => catalog.select('hero_closeup_package_backdrop@1.5'));
  expect(access.canCache()).toBe(false);
  if (change === 'logout') await act(async () => clearCredentials());
  else { owner = 'bob'; await act(async () => {expect(await pendingDownload()).toBe(false);}); }
  await act(async () => {await catalog.refresh();});
  expect(editor.history).toEqual(publicHistory);
  act(() => dispatch({type:'REDO'}));
  expect(editor.history.present).toEqual(publicHistory.present);
  expect(access.canCache()).toBe(true);
  // A pending PNG or fallback handler taken before either transition is stale.
  expect(publicCacheWrite()).toBe(false);
  expect(await pendingDownload()).toBe(false);
});

it('keeps a public regeneration and its entire undo stack independent of earlier private edits', async () => {
  await act(async () => root.render(createElement(Host)));
  const privateKey = await waitForTemplate('alice 的模板');
  const draft = {...createTextLayer(),text:'手工原稿'};
  act(() => dispatch({type:'ADD_LAYER',layer:draft}));
  act(() => catalog.select(privateKey));
  act(() => dispatch({type:'APPLY_PLAN',layers:[{...createTextLayer(),text:'私有模板'}],privateEntry:catalog.active}));
  act(() => dispatch({type:'SET_DOCUMENT_BACKGROUND',color:'#123456'}));
  act(() => catalog.select('hero_closeup_package_backdrop@1.5'));
  const publicLayer = {...createTextLayer(),text:'公共排版'};
  act(() => dispatch({type:'APPLY_PLAN',layers:[publicLayer]}));
  expect(access.canCache()).toBe(true);
  expect(access.publicDocument.layers).toEqual([publicLayer]);
  expect(access.publicDocument.background).not.toBe('#123456');
  expect(JSON.stringify(editor.history)).not.toContain('私有模板');
  act(() => dispatch({type:'UNDO'}));
  expect(editor.history.present.layers).toEqual([draft]);
});


