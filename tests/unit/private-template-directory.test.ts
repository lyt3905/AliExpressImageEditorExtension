import { expect, it } from 'vitest';
import * as registry from '../../src/services/composition/templates';
import { ServerApi, type FetchLike } from '../../src/services/server-api';
import source from '../../src/services/composition/templates/hero_closeup_package_backdrop.v1.4.json';

function record(id: number, name: string, change = {}) {
  return { id, name, code: 'custom-' + id, scope: 'USER', enabled: true, version: 1,
    previewImageUrl: null, definition: source, formatSupported: true, ...change };
}

function directory() {
  let server = 'https://workbench.test';
  let owner = 'alice';
  let rows = [record(3, '我的特写'), record(4, '另一个同名规格'), record(5, '已停用', {enabled:false}),
    record(6, '公共', {scope:'GLOBAL'})];
  let reply: (() => Promise<Response>) | undefined;
  const fetch: FetchLike = async (url, init) => {
    expect(url).toBe(server + '/api/admin/ai-cover-templates/mine');
    expect(init).toMatchObject({method:'GET', credentials:'include', cache:'no-store', redirect:'error'});
    if (reply) return reply();
    return Response.json({success:true, data:{ owner, templates: rows }});
  };
  const store = new registry.PrivateTemplateDirectory(async () => ({
    api: new ServerApi(server, fetch), username: owner,
  }));
  return {store, setUser(name: string) { owner = name; }, setServer(url:string) { server = url; },
    setRows(next: typeof rows) { rows = next; }, setReply(fn: typeof reply) {reply = fn;} };
}

it('lists only enabled private records and uses the exact selected definition even with colliding public and private ids', async () => {
  const {store, setRows} = directory();
  await store.refresh();
  const [first, second] = store.entries;
  expect(store.entries.map(x => x.name)).toEqual(['我的特写','另一个同名规格']);
  expect(first.key).not.toBe(second.key);
  expect(first.key).not.toBe('hero_closeup_package_backdrop@1.4');
  expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(store.parse(first.key).template?.id).toBe(source.id);
  expect(await store.authorize(first)).toBe(true);
  setRows([record(3, '改名', {version:2,definition:{...source, status:'draft'}})]);
  expect(await store.authorize(first)).toBe(false);
  expect(store.parse(second.key).template).toBeNull();
  const [updated] = store.entries;
  expect(updated.key).toBe(first.key);
  expect(updated.digest).not.toBe(first.digest);
  expect(store.parse(updated.key).template?.status).toBe('draft');
  expect(await store.authorize(updated)).toBe(true);
});

it('revokes a selected record on server and account changes, even if record IDs and definitions match', async () => {
  const {store, setUser, setServer, setReply} = directory();
  await store.refresh();
  const alice = store.entries[0];
  setUser('bob');
  expect(await store.authorize(alice)).toBe(false);
  expect(store.parse(alice.key).template).toBeNull();
  const bob = store.entries[0];
  setServer('https://other.example');
  expect(await store.authorize(bob)).toBe(false);
  const other = store.entries[0];
  setReply(async () => Response.json({success:false}, {status:401}));
  expect(await store.authorize(other)).toBe(false);
  expect(store.entries).toEqual([]);
});

it('refreshes private names and compatibility even when the record version and definition stay the same', async () => {
  const {store,setRows} = directory();
  await store.refresh();
  const original = store.entries[0];
  setRows([record(3,'改名')]);
  await store.refresh();
  expect(store.entries[0].name).toBe('改名');
  expect(store.contains(original)).toBe(true);
  setRows([record(3,'改名',{formatSupported:false})]);
  expect(await store.authorize(original)).toBe(false);
});

it('discards an old server response that arrives after logout or a different login', async () => {
  const {store, setReply} = directory();
  let send!: (r:Response) => void;
  let started!: () => void;
  const requested = new Promise<void>(resolve => {started = resolve;});
  setReply(() => {started(); return new Promise(resolve => {send = resolve;});});
  const pending = store.refresh();
  await requested;
  store.clear();
  send(Response.json({success:true,data:{owner:'alice',templates:[record(9, '旧账号模板')]}}));
  await pending;
  expect(store.entries).toEqual([]);
});

it('refuses a mismatched owner envelope and an unexpected server response without displaying the definition', async () => {
  const {store, setReply} = directory();
  setReply(async () => Response.json({success:true,data:{owner:'bob',templates:[record(10,'bob')]}}));
  await store.refresh();
  expect(store.entries).toEqual([]);
  setReply(async () => Response.json({success:true,data:[record(10,'无账号范围')]}));
  await store.refresh();
  expect(store.entries).toEqual([]);
});

it('does not reactivate a prior artwork grant when the same account returns after another session', async () => {
  const {store,setUser} = directory();
  await store.refresh();
  const first = store.entries[0];
  setUser('bob');
  await store.refresh();
  setUser('alice');
  await store.refresh();
  expect(store.contains(first)).toBe(false);
  expect(await store.authorize(store.entries[0])).toBe(true);
});

