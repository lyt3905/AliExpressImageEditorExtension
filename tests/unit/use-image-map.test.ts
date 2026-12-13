// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useImageMap, type ImageMap } from '../../src/editor/state/use-image-map';

it('publishes partially decoded images when a brand changes the URL list mid-load', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const loads = new Map<string, () => void>();
  vi.stubGlobal('Image', class {
    onload!: () => void;
    set src(url: string) { loads.set(url, this.onload); }
  });
  let images: ImageMap = {};
  function Gallery({urls}: {urls: string[]}) {
    images = useImageMap(urls);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const render = (urls: string[]) => act(async () => root.render(createElement(Gallery, {urls})));
  try {
    await render(['hero','box']);
    const stale = loads.get('box')!;
    await act(async () => loads.get('hero')!());
    await render(['hero','box','logo']);
    await act(async () => {
      stale();
      for (const load of loads.values()) load();
    });
    expect(Object.keys(images).sort()).toEqual(['box','hero','logo']);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
