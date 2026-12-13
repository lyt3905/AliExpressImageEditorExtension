import { identifyProduct, type Product } from './workflow-state';
import { DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE, DARK_POSTER, isWhiteCollage, packagedRotation } from '../shared/template-keys';
import {loadFillLog} from '../services/fill-log';


const preferred = [DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE, DARK_POSTER].map(key => key.split('@')[0]);
type Identity = Pick<Product, 'productId' | 'channelId'>;
export type TemplateHistoryState = 'first' | 'legacy-unknown' | 'rotating' | 'exhausted' | 'unavailable';
export interface VerifiedRound {
  sessionId: string;
  templateId: string;
  templateVersion: string;
  priorImage: string;
  verifiedImage: string;
  verifiedAt: number;
}

// Only exact, hash-addressed AliExpress renditions can change CDN hosts during an edit.
function asset(url: string): string {
  const hash = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:alicdn\.com|aliexpress-media\.com)\/kf\/(S[a-zA-Z0-9]{25,}\.(?:png|jpe?g|webp|avif))(?=[_?!#]|$)/i.exec(url);
  return hash ? '/kf/' + hash[1] : url;
}
export function chooseTemplate(history: VerifiedRound[], materialCount: number, legacy: boolean, catalogKeys?: string[]):
  {state:TemplateHistoryState; key?:string; previousSession?:string; error?:string} {
  if (!Number.isSafeInteger(materialCount) || materialCount < 1) throw Error('没有可用于排版的商品素材');
  const latest = history.at(-1);
  const keys = catalogKeys ?? packagedRotation.filter(row => row.minimum <= materialCount).map(row => row.key);
  const available = new Map<string, string>();
  for (const key of keys) {
    if (key.startsWith('private:') || !/^[^@]+@[^@]+$/.test(key)) continue;
    if (isWhiteCollage(key) && materialCount < 2) continue;
    const id = key.split('@')[0];
    if (!available.has(id)) available.set(id, key);
  }
  if (!available.size) return {state:'unavailable',error:'当前启用的模板均不适用于这些素材，请手动编辑'};

  // Replay verified fills against the eligible styles, including pre-cycle histories.
  const used = new Set<string>();
  for (const round of history) {
    if (available.has(round.templateId)) used.add(round.templateId);
    if (used.size === available.size) used.clear();
  }
  const nextId = [...preferred, ...available.keys()].find(id => available.has(id) && !used.has(id))!;
  const key = available.get(nextId);
  return {state:latest ? 'rotating' : legacy ? 'legacy-unknown' : 'first', key, previousSession:latest?.sessionId};
}

function storageKey(item: Identity) {
  return 'main-image-template-history-v1:' + item.channelId + ':' + item.productId;
}
async function load(item: Identity): Promise<VerifiedRound[]> {
  const key = storageKey(item);
  const raw = (await chrome.storage.local.get(key))[key];
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every(row => row && ['sessionId','templateId','templateVersion','priorImage','verifiedImage']
    .every(field => typeof row[field] === 'string' && row[field].length > 0))) throw Error('本商品的版式历史无法核实，请手动编辑');
  return raw;
}
export async function planTemplate(item: Identity, count: number, legacyTask = false, catalogKeys?: string[]) {
  const history = await load(item);
  const legacy = !history.length && (legacyTask || (await loadFillLog()).some(entry => {
    const product = identifyProduct(entry.url);
    return product?.channelId === item.channelId && product.productId === item.productId;
  }));
  return chooseTemplate(history,count,legacy,catalogKeys);
}

let pending: Promise<unknown> = Promise.resolve();
export function saveVerifiedRound(item: Identity, round: VerifiedRound, previous?: string) {
  const write = pending.then(async () => {
    const history = await load(item);
    const existing = history.find(entry => entry.sessionId === round.sessionId);
    if (existing) {
      if (existing.templateId === round.templateId && existing.templateVersion === round.templateVersion &&
        asset(existing.verifiedImage) === asset(round.verifiedImage)) return;
      throw Error('同一轮换图已有不同的核验记录');
    }
    const latest = history.at(-1);
    if (latest?.sessionId !== previous) throw Error('本商品的版式历史已变化，请人工核实');
    await chrome.storage.local.set({[storageKey(item)]:[...history, round]});
  });
  pending = write.catch(()=>undefined);
  return write;
}
