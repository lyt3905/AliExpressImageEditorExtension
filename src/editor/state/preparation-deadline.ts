import {AUTO_COMPOSE_GIVE_UP_MS, MAX_VISION_ENDPOINTS, VISION_TIMEOUT_MS} from '../../shared/constants';

// Include the whole vision failover chain and leave one minute for decoding/export.
export const PREPARATION_LIMIT_MS = AUTO_COMPOSE_GIVE_UP_MS + MAX_VISION_ENDPOINTS * VISION_TIMEOUT_MS + 60_000;

export function startPreparationDeadline(onTimeout: () => void, limit = PREPARATION_LIMIT_MS) {
  let preparing = true;
  let deadline = Date.now() + limit;
  let pausedAt: number | undefined;
  function timeout() {
    if (!preparing) return;
    preparing = false;
    onTimeout();
  }
  let timer = setTimeout(timeout, limit);
  function setPaused(paused:boolean) {
    if (!preparing || paused === (pausedAt != null)) return;
    if (paused) {
      pausedAt = Date.now();
      clearTimeout(timer);
    } else {
      deadline += Date.now() - pausedAt!;
      pausedAt = undefined;
      timer = setTimeout(timeout, Math.max(0, deadline - Date.now()));
    }
  }
  function stop() {
    preparing = false;
    clearTimeout(timer);
  }
  function isPreparing() {
    // Background tabs can resume after the deadline before their timer is delivered.
    if (pausedAt == null && Date.now() >= deadline) timeout();
    return preparing;
  }
  return {
    setPaused,
    stop,
    isPreparing,
    beginFill() {
      if (!isPreparing()) return false;
      stop();
      return true;
    },
  };
}
