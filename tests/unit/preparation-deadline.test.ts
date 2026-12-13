import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {startPreparationDeadline} from '../../src/editor/state/preparation-deadline';

describe('workflow preparation deadline', () => {
  beforeEach(() => {vi.useFakeTimers();});
  afterEach(() => {vi.useRealTimers();});
  it('excludes minimized time without granting extra time on repeated events', () => {
    const fail = vi.fn();
    const deadline = startPreparationDeadline(fail, 1000);
    vi.advanceTimersByTime(400);
    deadline.setPaused(true);
    vi.advanceTimersByTime(10000);
    deadline.setPaused(true);
    deadline.setPaused(false);
    vi.advanceTimersByTime(599);
    deadline.setPaused(false);
    expect(fail).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fail).toHaveBeenCalledOnce();
  });
  it('settles once even if hydration or export never returns and refuses a late fill', () => {
    const fail = vi.fn();
    const deadline = startPreparationDeadline(fail, 1000);
    vi.advanceTimersByTime(1000);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(deadline.beginFill()).toBe(false);
    expect(fail).toHaveBeenCalledTimes(1);
  });
  it('detects expiration even when the browser deferred the timeout callback', () => {
    const fail = vi.fn();
    const deadline = startPreparationDeadline(fail, 1000);
    vi.setSystemTime(Date.now()+1001);
    expect(deadline.beginFill()).toBe(false);
    expect(fail).toHaveBeenCalledTimes(1);
  });
  it('does not interrupt a legitimately started fill', () => {
    const fail = vi.fn();
    const deadline = startPreparationDeadline(fail, 1000);
    expect(deadline.beginFill()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(fail).not.toHaveBeenCalled();
    expect(deadline.beginFill()).toBe(false);
  });
});
