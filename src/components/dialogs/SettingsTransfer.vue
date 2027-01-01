<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { isWorking } from "@/composables/useProgress";
import { settingsReady, snapshotSettings, useSettings } from "@/composables/useSettings";
import { disconnectWorkspaces, sqlImportBlocked } from "@/composables/useSqlWorkspace";
import { dismissToast, showToast } from "@/composables/useToast";
import type { MailAccountView } from "@/types/mail";
import { encryptSettings, decryptSettings, maxArchiveSize } from "@/utils/settingsArchive";
import { createBackup, prepareImport, applyImport, validateBackup, type SettingsBackup } from "@/utils/settingsTransfer";
import type { TreeNode } from "@/utils/sourceTree";

const { i18n } = useI18n();
const t = computed(() => i18n.value.transfer);
const { flushSettings } = useSettings();
const { compose } = useMail();
const importing = ref(false);
const busy = ref(false);
const browser = "__GITSTREAM_MOCK__" in window;
const picker = ref<HTMLInputElement>();
const file = shallowRef<File>();
const password = ref("");
const repeat = ref("");
const preview = shallowRef<SettingsBackup>();
const trusted = ref(false);
const sourceCount = computed(() => countSources(JSON.parse(preview.value?.storage["gitstream:repo-tree"] ?? "[]")));
const accounts = () => invoke<MailAccountView[]>("mail_accounts");
let lastError = 0;
function error(title: string) {
  lastError = showToast({ kind: "error", title });
}

function countSources(nodes: TreeNode[]): number {
  return nodes.reduce((sum, n) => sum + (n.type === "folder" ? countSources(n.children) : 1), 0);
}

function reset(mode: boolean) {
  dismissToast(lastError);
  importing.value = mode;
  password.value = repeat.value = "";
  trusted.value = false;
  preview.value = file.value = undefined;
  if (picker.value) picker.value.value = "";
}

async function chooseFile() {
  dismissToast(lastError);
  if (browser) return picker.value?.click();
  busy.value = true;
  try {
    const archive = await invoke<{ name: string; contents: string } | null>("open_settings_archive");
    if (!archive) return;
    const bytes = Uint8Array.from(atob(archive.contents), char => char.charCodeAt(0));
    file.value = new File([bytes], archive.name);
    password.value = "";
  } catch {
    file.value = undefined;
    error(t.value.openError);
  } finally {
    busy.value = false;
  }
}

function select() {
  file.value = picker.value?.files?.[0];
  password.value = "";
}

async function save(bytes: Uint8Array<ArrayBuffer>) {
  if (!browser) return invoke<boolean>("save_settings_archive", bytes);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  a.download = "settings.gitstream";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return true;
}

async function submit() {
  if (busy.value) return;
  dismissToast(lastError);
  busy.value = true;
  try {
    if (!importing.value) {
      if (Array.from(password.value.trim()).length < 8) return error(t.value.weak);
      if (password.value !== repeat.value) return error(t.value.mismatch);
      await settingsReady;
      const backup = createBackup(snapshotSettings(), await accounts(), localStorage);
      const bytes = await encryptSettings(backup, password.value);
      if (await save(bytes)) {
        reset(false);
        showToast({ kind: "success", title: t.value.saved });
      }
    } else if (!preview.value) {
      if (!file.value || !password.value) return error(t.value.missing);
      if (file.value.size > maxArchiveSize) return error(t.value.invalid);
      const bytes = new Uint8Array(await file.value.arrayBuffer());
      preview.value = validateBackup(await decryptSettings(bytes, password.value));
      password.value = "";
    } else if (trusted.value) {
      if (sqlImportBlocked() || isWorking.value || compose.value) return error(t.value.busy);
      await flushSettings();
      const next = prepareImport(preview.value, await accounts(), localStorage);
      sessionStorage.setItem("settingsImported", "1");
      await applyImport(localStorage, next.storage, () => invoke("import_settings", {
        settings: next.settings, accounts: next.accounts,
      }));
      await disconnectWorkspaces();
      window.location.reload();
    }
  } catch {
    if (preview.value) sessionStorage.removeItem("settingsImported");
    error(!importing.value ? t.value.saveError : preview.value ? t.value.failed : t.value.invalid);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="transfer" @submit.prevent="submit">
    <div class="modes">
      <button v-for="mode in [false, true]" :key="String(mode)" type="button" :disabled="busy"
        :aria-pressed="importing === mode" @click="reset(mode)">{{ mode ? t.import : t.export }}</button>
    </div>
    <template v-if="!preview">
      <div v-if="importing" class="file">
        <input v-if="browser" ref="picker" hidden type="file" accept=".gitstream" @change="select" />
        <button type="button" class="btn btn-secondary" :disabled="busy" @click="chooseFile">{{ t.select }}</button>
        <span>{{ file?.name }}</span>
      </div>
      <label>{{ t.password }}
        <input v-model="password" class="form-input" type="password" :disabled="busy"
          :autocomplete="importing ? 'off' : 'new-password'" :placeholder="importing ? '' : t.min" />
      </label>
      <label v-if="!importing">{{ t.repeat }}
        <input v-model="repeat" class="form-input" type="password" autocomplete="new-password" :disabled="busy" />
      </label>
    </template>
    <template v-else>
      <strong>{{ file?.name }}</strong>
      <div class="summary">
        <span>{{ t.language }} · {{ preview.settings.language.toUpperCase() }}</span>
        <span>{{ t.sources }} · {{ sourceCount }}</span>
        <span>{{ t.profiles }} · {{ preview.accounts.length }}</span>
      </div>
      <label class="review">
        <input v-model="trusted" type="checkbox" :disabled="busy" />
        {{ t.review }}
      </label>
    </template>
    <div class="actions">
      <button v-if="preview" type="button" class="btn btn-secondary" :disabled="busy" @click="reset(true)">{{ t.back }}</button>
      <button type="submit" class="btn btn-primary" :disabled="busy || (!!preview && !trusted)">
        {{ busy ? t.working : preview ? t.confirm : importing ? t.verify : t.save }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.transfer { display: grid; gap: 14px; max-width: 470px; font-size: var(--font-size-sm); overflow-wrap: anywhere; }
.modes, .actions, .summary, .file, .review { display: flex; align-items: center; gap: 10px; }
.actions, .summary { flex-wrap: wrap; }
.modes { gap: 2px; padding: 3px; border-radius: var(--radius); background: var(--bg-primary); width: fit-content; }
.modes button { border-radius: var(--radius); padding: 6px 16px; color: var(--text-secondary); }
.modes button:hover { background: var(--bg-hover); }
.modes button[aria-pressed=true] { color: var(--accent); background: var(--bg-active); }
label, .summary { color: var(--text-secondary); line-height: 1.5; }
.form-input { display: block; margin-top: 4px; max-width: 340px; }
.review { align-items: flex-start; }
.review input { margin-top: 3px; flex-shrink: 0; }
.actions .btn { white-space: normal; height: auto; }
</style>
