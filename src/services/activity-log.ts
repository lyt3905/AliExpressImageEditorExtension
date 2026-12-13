export const ACTIVITY_KEY = 'aiee:activity-log';
export const ACTIVITY_LIMIT = 200;

export interface ActivityEntry {
  at: number;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export function readActivity(value: unknown): ActivityEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is ActivityEntry =>
    entry && Number.isFinite(entry.at) && typeof entry.message === 'string' &&
    ['info', 'warning', 'error'].includes(entry.level)
  ).slice(0, ACTIVITY_LIMIT);
}

type Activity = Omit<ActivityEntry, 'at'>;
let pending = Promise.resolve();

// Only the service worker writes. Queue entire read-modify-write operations
// because a toolbar click and an editor response can arrive together.
export function recordActivity(...events: Activity[]): Promise<void> {
  if (!events.length) return Promise.resolve();
  const entries = events.map(event => ({...event, at: Date.now()})).reverse();
  pending = pending.then(async () => {
    const stored = await chrome.storage.local.get(ACTIVITY_KEY);
    const next = [...entries, ...readActivity(stored[ACTIVITY_KEY])].slice(0, ACTIVITY_LIMIT);
    await chrome.storage.local.set({[ACTIVITY_KEY]: next});
  }).catch(() => console.warn('[AIEE] 无法保存运行日志'));
  return pending;
}
