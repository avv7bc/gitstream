import { ref } from "vue";

export const inTray = ref(false);

// Планируем следующий цикл только после завершения предыдущего. Скрытие
// окна не прерывает уже запущенные команды Git.
export function createRepoPoll(refresh: () => Promise<void>) {
  let paused = false;
  let running = false;
  let timer = setTimeout(tick, 1000);

  async function tick() {
    running = true;
    try {
      await refresh();
    } finally {
      running = false;
      if (!paused) timer = setTimeout(tick, 1000);
    }
  }

  return {
    pause() {
      paused = true;
      clearTimeout(timer);
    },
    resume() {
      if (!paused) return;
      paused = false;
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
