import { afterEach, expect, it, vi } from 'vitest';
import { ACTIVITY_KEY, ACTIVITY_LIMIT, recordActivity, type ActivityEntry } from '../../src/services/activity-log';

afterEach(() => vi.unstubAllGlobals());

it('keeps concurrent events in arrival order, caps history and recovers after a failed write', async () => {
  let saved: ActivityEntry[] = [];
  const set = vi.fn(async (patch: Record<string, ActivityEntry[]>) => { saved = patch[ACTIVITY_KEY]; });
  vi.stubGlobal('chrome', {storage:{local:{get:async () => ({[ACTIVITY_KEY]:saved}), set}}});
  const log = (message: string) => recordActivity({level:'info', message});
  set.mockRejectedValueOnce(Error('quota'));
  await log('failed write');
  await Promise.all(Array.from({length:ACTIVITY_LIMIT + 3}, (_, index) => log(String(index))));
  expect(saved.map(entry => entry.message)).toEqual(
    Array.from({length:ACTIVITY_LIMIT}, (_, index) => String(ACTIVITY_LIMIT + 2 - index)),
  );
});
