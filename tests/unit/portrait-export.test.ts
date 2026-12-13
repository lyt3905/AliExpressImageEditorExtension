import { afterEach, expect, it, vi } from 'vitest';
import { portraitFromSquare } from '../../src/services/portrait-export';

afterEach(() => vi.unstubAllGlobals());
it('draws the entire square over white with 125px padding and encodes the 750×1000 result', async () => {
  const bitmap = {width:800, height:800, close:vi.fn()};
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  const paint = {fillStyle:'', fillRect:vi.fn(), drawImage:vi.fn()};
  const output = new Blob(['portrait'], {type:'image/png'});
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(width:number,height:number) { expect([width,height]).toEqual([750,1000]); }
    getContext() {return paint;}
    async convertToBlob(options:ImageEncodeOptions) { expect(options.type).toBe('image/png'); return output; }
  });
  expect(await portraitFromSquare(new Blob(['square']))).toBe(output);
  expect(paint.fillStyle).toBe('#ffffff');
  expect(paint.fillRect).toHaveBeenCalledWith(0,0,750,1000);
  expect(paint.drawImage).toHaveBeenCalledWith(bitmap,0,125,750,750);
  expect(bitmap.close).toHaveBeenCalledOnce();
});

