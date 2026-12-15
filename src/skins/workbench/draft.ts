// Черновик сообщения коммита дорожки «Коммит» — модульное состояние.
//
// Раскладка Workbench пересоздаётся при смене скина (Workbench → другой →
// Workbench), поэтому черновик живёт вне компонента: введённый заголовок,
// описание и флаг Amend переживают смену скина. Черновик привязан к
// репозиторию: открыт другой репо — поля очищаются (см. bindDraftRepo).
import { ref } from "vue";

export const draftTitle = ref("");
export const draftDescription = ref("");
export const draftAmend = ref(false);

/** Сообщение HEAD, подставленное включением Amend (чтобы убрать его при выключении). */
export const draft = {
  amendPrefill: null as { title: string; description: string } | null,
  repo: null as string | null,
};

export function clearDraft() {
  draftTitle.value = "";
  draftDescription.value = "";
  draftAmend.value = false;
  draft.amendPrefill = null;
}

/** Привязать черновик к репозиторию; при смене репо черновик очищается. */
export function bindDraftRepo(repo: string | null) {
  if (draft.repo === repo) return;
  if (draft.repo !== null) clearDraft();
  draft.repo = repo;
}
