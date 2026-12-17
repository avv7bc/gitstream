import { listen } from "@tauri-apps/api/event";
import { ref, watch } from "vue";
import { useRepo } from "@/composables/useRepo";

// «Последняя операция» для строки состояния. Источник — то же событие
// git_command, что пишет Git output: backend шлёт его для мутаций и сетевых
// команд (query-команды не логируются), так что последняя успешная запись —
// это последнее действие пользователя. Событие не несёт путь репозитория,
// поэтому при смене репозитория значение сбрасывается.

export interface LastOperation {
  // Подкоманда git с заглавной буквы: Commit, Push, Checkout…
  name: string;
  // Короткий SHA нового коммита (из вывода `[branch sha] message`), если есть.
  sha: string | null;
  at: number;
}

const lastOperation = ref<LastOperation | null>(null);

// Опции git перед подкомандой, у которых значение идёт отдельным аргументом.
const OPTS_WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace"]);

// "$ git -c x=y commit -F -" → "commit". Не git-команды (напр. «(update)
// pkexec …» из автообновления) и пустые строки → null.
export function parseGitSubcommand(cmd: string): string | null {
  const tokens = cmd.trim().replace(/^\$\s+/, "").split(/\s+/);
  if (tokens[0] !== "git") return null;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (OPTS_WITH_VALUE.has(t)) {
      i++;
      continue;
    }
    if (t.startsWith("-")) continue;
    // Подкоманда git — латиница, цифры и дефис; служебные записи вроде
    // «$ git (update) pkexec …» из автообновления — не операции git.
    return /^[a-z][a-z0-9-]*$/.test(t) ? t : null;
  }
  return null;
}

// Вывод git commit/cherry-pick/revert: "[main 9f41c2a] message",
// "[main (root-commit) 9f41c2a] …", "[detached HEAD 9f41c2a] …".
const COMMIT_SHA_RE = /^\[[^\]\n]*? ([0-9a-f]{7,40})\]/m;

listen<{ cmd: string; output: string; success: boolean }>("git_command", (event) => {
  const { cmd, output, success } = event.payload;
  if (success === false) return;
  const sub = parseGitSubcommand(cmd);
  if (!sub) return;
  const sha = output ? (COMMIT_SHA_RE.exec(output)?.[1]?.slice(0, 7) ?? null) : null;
  lastOperation.value = {
    name: sub.charAt(0).toUpperCase() + sub.slice(1),
    sha,
    at: Date.now(),
  };
}).catch(() => { /* вне Tauri (тесты) событий нет */ });

// Событие не привязано к репозиторию — при переключении начинаем с нуля.
watch(useRepo().repoPath, () => { lastOperation.value = null; });

export function useLastOperation() {
  return { lastOperation };
}
