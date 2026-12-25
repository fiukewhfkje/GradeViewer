export const SCHOOLOGY_CREDITS = 50;
export const SCHOOLOGY_REFILL_MS = 5000;

export interface SchoologyBudget {
  requests: number[];
  total: number;
  fullScan?: number;
}

export function schoologyDelay(
  budget: SchoologyBudget,
  cost: number,
  now = Date.now(),
  refillMs = SCHOOLOGY_REFILL_MS,
) {
  if ((budget.requests.at(-1) ?? 0) > now) budget.requests = [];
  const active = budget.requests.filter((time) => time > now - refillMs);
  const needed = Math.min(Math.max(0, Math.ceil(cost)), SCHOOLOGY_CREDITS);
  const index = active.length + needed - SCHOOLOGY_CREDITS - 1;
  return index < 0 ? 0 : Math.max(0, active[index] + refillMs - now);
}

export async function reserveSchoologyRead(
  budget: SchoologyBudget,
  signal: AbortSignal,
  refillMs = SCHOOLOGY_REFILL_MS,
) {
  for (;;) {
    signal.throwIfAborted();
    const now = Date.now();
    const delay = schoologyDelay(budget, 1, now, refillMs);
    if (!delay) {
      budget.requests = budget.requests.filter((time) => time > now - refillMs);
      budget.requests.push(now);
      budget.total++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, delay);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
