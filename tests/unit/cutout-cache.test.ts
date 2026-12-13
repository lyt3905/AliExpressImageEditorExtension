import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import { createCutoutCache, resolveCutout } from '../../src/services/cutout-cache';

const scope = {
  sourceUrl: 'https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?channelId=42&productId=1',
  baseUrl: 'https://cutout.example/api/',
  username: 'seller@example.test',
};
const output = (value: string) => ({ blob: new Blob([value], {type: 'image/png'}), width: 100, height: 60 });
const fresh = (value: string) => new Blob([value], {type: 'image/jpeg'});
let factory: IDBFactory;
let now: number;

beforeEach(() => {
  factory = new IDBFactory();
  now = 1_000_000;
});

it('reuses identical bytes in another session but misses changed bytes, stores, servers and accounts', async () => {
  const cache = createCutoutCache({factory, now: () => now});
  const cutout = vi.fn(async () => output('valid cutout'));
  const first = await resolveCutout(fresh('same bytes'), scope, cutout, cache);
  expect(first.reused).toBe(false);
  const anotherProduct = { ...scope, sourceUrl: scope.sourceUrl.replace('productId=1', 'productId=2') };
  const hit = await resolveCutout(fresh('same bytes'), anotherProduct, cutout, createCutoutCache({factory, now: () => now}));
  expect(hit.reused).toBe(true);
  expect(await hit.blob.text()).toBe('valid cutout');
  expect(hit.digest).toBe(first.digest);

  for (const [image, target] of [
    [fresh('new bytes!'), scope],
    [fresh('same bytes'), { ...scope, sourceUrl: scope.sourceUrl.replace('channelId=42', 'channelId=84') }],
    [fresh('same bytes'), { ...scope, baseUrl: 'https://other.example/api/' }],
    [fresh('same bytes'), { ...scope, username: 'other@example.test' }],
    [fresh('same bytes'), { ...scope, sourceUrl: scope.sourceUrl + '&channelId=84' }],
  ] as const) {
    expect((await resolveCutout(image, target, cutout, cache)).reused).toBe(false);
  }
  expect(cutout).toHaveBeenCalledTimes(6);
});

it('prunes expired entries and enforces count and byte limits across concurrent stores', async () => {
  const cache = createCutoutCache({factory, now: () => now, maxEntries: 2, maxBytes: 8, maxAgeMs: 100});
  await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(id => cache.put(id, output('123'))));
  const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
  expect((await Promise.all(keys.map(key => cache.get(key)))).filter(Boolean)).toHaveLength(2);
  now += 50;
  await cache.put('medium', output('123456'));
  expect((await Promise.all(keys.map(key => cache.get(key)))).every(entry => entry === null)).toBe(true);
  expect(await cache.get('medium')).not.toBeNull();
  await cache.put('oversize', output('123456789'));
  expect(await cache.get('oversize')).toBeNull();
  now += 51;
  expect(await cache.get('medium')).not.toBeNull();
  now += 50;
  expect(await cache.get('medium')).toBeNull();
});

it('uses the normal path on cache failure and never caches a failed cutout', async () => {
  const unavailable = {
    get: vi.fn().mockRejectedValue(Error('unavailable')),
    put: vi.fn().mockRejectedValue(Error('quota')),
    clear: vi.fn(),
  };
  const generate = vi.fn(async () => output('normal'));
  expect((await resolveCutout(fresh('a'), scope, generate, unavailable)).reused).toBe(false);
  expect(generate).toHaveBeenCalledOnce();
  const cache = createCutoutCache({factory, now: () => now});
  await expect(resolveCutout(fresh('a'), scope, async () => { throw Error('service unavailable'); }, cache)).rejects.toThrow('service unavailable');
  expect((await resolveCutout(fresh('a'), scope, generate, cache)).reused).toBe(false);
  await cache.clear();
  expect((await resolveCutout(fresh('a'), scope, generate, cache)).reused).toBe(false);
});
