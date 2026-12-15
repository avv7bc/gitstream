// Мини-диффстат (+N −M) для карточек дорожек Workbench.
//
// Отдельной команды numstat у бэкенда нет, поэтому берём существующую
// `get_diff_file` (с нулевым контекстом — минимум вывода) для каждого файла
// дорожки. Запросы тихие (мимо индикатора прогресса useProgress): это фоновая
// косметика, а не действие пользователя.
//
// Экономия процессов git:
//  - App поллит статус раз в секунду и каждый раз пересоздаёт массив files,
//    поэтому следим не за массивом (deep), а за строковым ключом списка
//    запросов: он меняется, только когда реально меняется набор файлов или их
//    состояние;
//  - ответы кэшируются по (сторона, путь, state, staged) — при смене ключа
//    запрашиваются только новые/изменившиеся файлы;
//  - `enabled=false` (дорожки скрыты) — ничего не запрашиваем;
//  - `invalidate()` сбрасывает кэш после мутаций, меняющих цифры при тех же
//    состояниях (коммит, частичный stage), и при возврате фокуса в окно
//    (файлы могли поменяться в редакторе).
// Ограничения: не больше MAX_FILES карточек и CONCURRENCY параллельных
// запросов; ответы устаревшей загрузки отбрасываются по seq.
import { computed, onUnmounted, ref, watch, type Ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { FileDiff, FileState, StagedState } from "@/types";

export interface LaneStat {
  add: number;
  del: number;
  binary: boolean;
}

export interface LaneStatRequest {
  path: string;
  /** Сторона диффа: индекс (true) или рабочая копия (false). */
  staged: boolean;
  state: FileState;
  stagedState: StagedState;
}

const MAX_FILES = 60;
const CONCURRENCY = 4;
const DEBOUNCE_MS = 120;

export function statKey(path: string, staged: boolean): string {
  return `${staged ? "S" : "W"}:${path}`;
}

/** Ключ кэша: тот же файл в другом состоянии — другие цифры. */
function entryKey(r: LaneStatRequest): string {
  return `${statKey(r.path, r.staged)}|${r.state}|${r.stagedState}`;
}
/** statKey из ключа кэша (state/stagedState без «|», путь — может быть с ним). */
function statKeyOf(k: string): string {
  return k.slice(0, k.lastIndexOf("|", k.lastIndexOf("|") - 1));
}

export function useLaneStats(
  repoPath: Ref<string | null>,
  requests: Ref<LaneStatRequest[]>,
  enabled: Ref<boolean>,
) {
  const stats = ref<Record<string, LaneStat>>({});
  const cache = new Map<string, LaneStat>();
  let cacheRepo: string | null = null;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const list = computed(() => requests.value.slice(0, MAX_FILES));

  // Строковый ключ: пустой, когда грузить нечего/некуда.
  const requestKey = computed(() => {
    if (!enabled.value || !repoPath.value) return "";
    return `${repoPath.value}\n${list.value.map(entryKey).join("\n")}`;
  });

  function rebuild(items: LaneStatRequest[]) {
    const next: Record<string, LaneStat> = {};
    for (const r of items) {
      const s = cache.get(entryKey(r));
      if (s) next[statKey(r.path, r.staged)] = s;
    }
    stats.value = next;
  }

  async function load() {
    timer = null;
    const my = ++seq;
    const repo = repoPath.value;
    if (disposed || !enabled.value) return;
    if (!repo) {
      cache.clear();
      cacheRepo = null;
      stats.value = {};
      return;
    }
    if (cacheRepo !== repo) {
      cache.clear();
      cacheRepo = repo;
    }
    const items = list.value;
    // Кэш хранит только текущий набор — исчезнувшие файлы выбрасываем.
    const live = new Set(items.map(entryKey));
    for (const k of [...cache.keys()]) if (!live.has(k)) cache.delete(k);

    const missing = items.filter((r) => !cache.has(entryKey(r)));
    if (missing.length === 0) {
      rebuild(items);
      return;
    }
    const fetched = new Map<string, LaneStat>();
    let i = 0;
    async function worker() {
      while (i < missing.length) {
        if (my !== seq) return;
        const r = missing[i++];
        try {
          const d = await invoke<FileDiff>("get_diff_file", {
            repoPath: repo,
            file: r.path,
            staged: r.staged,
            context: 0,
          });
          fetched.set(entryKey(r), { add: d.insertions, del: d.deletions, binary: d.binary });
        } catch {
          /* нет данных — карточка просто без диффстата */
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker));
    if (my !== seq || disposed) return;
    for (const [k, v] of fetched) cache.set(k, v);
    // Заменяем целиком, когда всё пришло: без мигания промежуточных значений.
    rebuild(items);
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    // Новая загрузка отменяет ответы предыдущей, даже если та ещё в пути.
    seq++;
    if (disposed) return;
    timer = setTimeout(() => void load(), DEBOUNCE_MS);
  }

  /** Сбросить кэш (весь или по путям) и перечитать видимые карточки. */
  function invalidate(paths?: string[]) {
    if (!paths) cache.clear();
    else {
      const set = new Set(paths);
      for (const k of [...cache.keys()]) {
        if (set.has(statKeyOf(k).slice(2))) cache.delete(k);
      }
    }
    if (requestKey.value) schedule();
  }

  /**
   * Свежие цифры одного файла, уже полученные другим путём (дифф выбранного
   * файла в нижней панели). Если они отличаются от кэша — файл изменился при
   * том же состоянии (частичный stage хунка, правка на диске): обновляем его
   * и перечитываем вторую сторону того же файла.
   */
  function observe(path: string, staged: boolean, stat: LaneStat) {
    const r = list.value.find((x) => x.path === path && x.staged === staged);
    if (!r) return;
    const k = entryKey(r);
    const old = cache.get(k);
    if (old && old.add === stat.add && old.del === stat.del && old.binary === stat.binary) return;
    cache.set(k, stat);
    rebuild(list.value);
    if (old) invalidateSide(path, !staged);
  }

  function invalidateSide(path: string, staged: boolean) {
    const sk = statKey(path, staged);
    let hit = false;
    for (const k of [...cache.keys()]) {
      if (statKeyOf(k) === sk) {
        cache.delete(k);
        hit = true;
      }
    }
    if (hit && requestKey.value) schedule();
  }

  watch(
    requestKey,
    (key) => {
      if (key) schedule();
      else {
        // Дорожки скрыты или репо закрыт: отменяем запланированное и
        // запросы в пути, кэш оставляем до возвращения.
        if (timer) clearTimeout(timer);
        timer = null;
        seq++;
        if (!repoPath.value) {
          cache.clear();
          cacheRepo = null;
          stats.value = {};
        }
      }
    },
    { immediate: true },
  );

  // Вернулись в окно после отлучки (≥ 1,5 с) — файлы могли поменяться в
  // редакторе. Первый фокус без предшествующего blur ничего не делает.
  let blurredAt = 0;
  function onWindowBlur() {
    blurredAt = Date.now();
  }
  function onWindowFocus() {
    const away = blurredAt ? Date.now() - blurredAt : 0;
    blurredAt = 0;
    if (away >= 1500 && requestKey.value) invalidate();
  }
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("focus", onWindowFocus);

  onUnmounted(() => {
    disposed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    seq++;
    window.removeEventListener("blur", onWindowBlur);
    window.removeEventListener("focus", onWindowFocus);
  });

  return { stats, invalidate, observe };
}
