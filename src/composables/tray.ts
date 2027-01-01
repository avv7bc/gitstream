import { ref } from "vue";

export const inTray = ref(false);

// Планируем следующий цикл только после завершения предыдущего. Скрытие
// окна не прерывает уже запущенные команды Git.
export function createRepoPoll(refresh: () => Promise<boolean | void>) {
  let paused = false;
  let running = false;
  let quietTicks = 0;
  let timer = setTimeout(tick, 1000);
  function activity() {
    const sleeping = quietTicks >= 3;
    quietTicks = 0;
    if (sleeping && !paused && !running) {
      clearTimeout(timer);
      timer = setTimeout(tick, 1000);
    }
  }

  async function tick() {
    running = true;
    try {
      const changed = await refresh();
      quietTicks = changed ? 0 : quietTicks + 1;
    } finally {
      running = false;
      const delay = quietTicks < 3 ? 1000 : quietTicks < 6 ? 3000 : 10000;
      if (!paused) timer = setTimeout(tick, delay);
    }
  }

  return {
    activity,
    pause() {
      paused = true;
      clearTimeout(timer);
    },
    resume() {
      if (!paused) return;
      paused = false;
      quietTicks = 0;
      if (!running) void tick();
    },
  };
}

export async function handleWindowClose(
  event: { preventDefault(): void },
  closedModal: boolean,
  closeToTray: boolean,
  hide: () => Promise<boolean>,
  cleanup: () => Promise<void>,
) {
  if (closedModal || (closeToTray && await hide().catch(() => false))) {
    event.preventDefault();
    return;
  }
  await cleanup();
}
