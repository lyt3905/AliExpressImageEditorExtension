import {AUTO_COMPOSE_GIVE_UP_MS, MAX_VISION_ENDPOINTS, VISION_TIMEOUT_MS} from '../../shared/constants';

// Include the whole vision failover chain and leave one minute for decoding/export.
export const PREPARATION_LIMIT_MS = AUTO_COMPOSE_GIVE_UP_MS + MAX_VISION_ENDPOINTS * VISION_TIMEOUT_MS + 60_000;

export function startPreparationDeadline(onTimeout: () => void, limit = PREPARATION_LIMIT_MS) {
  let preparing = true;
  const deadline = Date.now() + limit;
  function timeout() {
    if (!preparing) return;
    preparing = false;
    onTimeout();
  }
  const timer = setTimeout(timeout, limit);
  function stop() {
    preparing = false;
    clearTimeout(timer);
  }
  function isPreparing() {
    // Background tabs can resume after the deadline before their timer is delivered.
    if (Date.now() >= deadline) timeout();
    return preparing;
  }
  return {
    stop,
    isPreparing,
    beginFill() {
      if (!isPreparing()) return false;
      stop();
      return true;
    },
  };
}
