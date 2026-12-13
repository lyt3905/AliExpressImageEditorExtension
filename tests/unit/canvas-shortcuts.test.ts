// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { handleHistoryShortcut } from '../../src/editor/state/canvas-shortcuts';
import { createEditorState, createLayerFromMaterial, editorReducer } from '../../src/editor/state/editor-reducer';

it('undoes pasted cutouts one at a time, preserves text undo, and restores a layer with Shift', () => {
  let state = createEditorState();
  for (const id of ['a', 'b']) {
    const layer = createLayerFromMaterial({id, imageId:id, blobId:id, kind:'cutout', width:120,
      height:240, url:'blob:' + id, label:id});
    state = editorReducer(state,{type:'ADD_LAYER',layer});
  }
  const undo = () => { state = editorReducer(state,{type:'UNDO'}); };
  const redo = () => { state = editorReducer(state,{type:'REDO'}); };
  const host = document.createElement('div');
  host.innerHTML = '<canvas></canvas><input type="checkbox"><input type="text"><div contenteditable="true"><b></b></div>';
  host.addEventListener('keydown',event => handleHistoryShortcut(event,undo,redo));
  function press(selector: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true,cancelable:true,...options});
    host.querySelector(selector)!.dispatchEvent(event);
    return event.defaultPrevented;
  }
  expect(press('b')).toBe(false);
  expect(press('[type=text]')).toBe(false);
  expect(press('canvas',{isComposing:true})).toBe(false);
  expect(state.history.present.layers).toHaveLength(2);
  expect(press('canvas')).toBe(true);
  expect(state.history.present.layers).toHaveLength(1);
  expect(press('[type=checkbox]')).toBe(true);
  expect(state.history.present.layers).toHaveLength(0);
  expect(press('canvas',{shiftKey:true,key:'Z'})).toBe(true);
  expect(state.history.present.layers[0]).toMatchObject({materialId:'a'});
});
