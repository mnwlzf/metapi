import { settleProfitDays } from './profitService.js';

/**
 * Keeps the profit archive ahead of the sub2api retention cleanup.
 *
 * The workspace archives the day it displays, but a day nobody opens would never
 * be captured — and once sub2api deletes its usage logs that day is gone for
 * good. This pass runs on an interval, looks at the last few closed days and
 * archives whatever is still missing.
 */

const INTERVAL_MS = 60 * 60_000;
const DAYS_BACK = 3;

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let stopped = false;

async function tick(): Promise<void> {
  if (running || stopped) return;
  running = true;
  try {
    await settleProfitDays(DAYS_BACK);
  } catch {
    console.warn('[Profit] 归档最近结算日失败，下一轮重试');
  } finally {
    running = false;
  }
}

export function startProfitArchiveScheduler(): void {
  if (timer) return;
  stopped = false;
  const loop = async () => {
    await tick();
    if (!stopped) timer = setTimeout(() => void loop(), INTERVAL_MS);
  };
  // Delay the first run so startup migration and collection finish first.
  timer = setTimeout(() => void loop(), 90_000);
}

export async function stopProfitArchiveScheduler(): Promise<void> {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
