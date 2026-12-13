import { DEFAULT_IMAGE_EFFECTS } from '../../shared/constants';
import type { ImageEffects } from '../../shared/types';
import { normalizeImageEffects } from '../image-effects';

type Issue = (path: string, message: string) => void;

/** Keep only the declared keys so individual layers can override a shared shadow. */
export function imageEffectOverrides(
  raw: unknown,
  path: string,
  issue: Issue,
): Partial<ImageEffects> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    issue(path, '需要图片效果对象');
    return undefined;
  }
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (!Object.hasOwn(DEFAULT_IMAGE_EFFECTS, name)) {
      issue(path + '.' + key, '未知的图片效果字段 ' + key);
      continue;
    }
    const example = DEFAULT_IMAGE_EFFECTS[name as keyof ImageEffects];
    if (
      typeof value !== typeof example ||
      (typeof value === 'number' && !Number.isFinite(value)) ||
      (typeof value === 'string' && !/^#[0-9a-f]{6}$/i.test(value))
    ) {
      issue(path + '.' + key, '无效的效果参数');
      continue;
    }
    properties[name] = value;
  }
  const normalized = normalizeImageEffects(properties);
  return Object.fromEntries(Object.keys(properties).map((k) => [k, normalized[k as keyof ImageEffects]]));
}

export function parsePostProcessing(raw: unknown, issue: Issue) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    issue('post_processing', '需要对象');
    return undefined;
  }
  const data = raw as Record<string, unknown>;
  for (const key of Object.keys(data))
    if (!['random_noise', 'random_noise_percent'].includes(key))
      issue('post_processing.' + key, '未知后处理');
  if (data.random_noise !== undefined && typeof data.random_noise !== 'boolean')
    issue('post_processing.random_noise', '需要布尔值');
  let bounds: [number, number] | undefined;
  const pct = data.random_noise_percent;
  if (pct !== undefined) {
    if (
      Array.isArray(pct) &&
      pct.length === 2 &&
      pct.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100) &&
      pct[0] <= pct[1]
    )
      bounds = [pct[0], pct[1]];
    else issue('post_processing.random_noise_percent', '需要 0..100 的有序区间');
  }
  return { randomNoise: data.random_noise === true, randomNoisePercent: bounds };
}
