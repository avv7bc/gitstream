import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { UpdateInfo } from "@/types";
import { logNotice } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";

const updateInfo = ref<UpdateInfo | null>(null);

export function useUpdate() {
  async function checkForUpdate() {
    try {
      const info = await invoke<UpdateInfo | null>("check_for_update");
      updateInfo.value = info;
      if (info) logNotice(`${useI18n().i18n.value.update.available}: v${info.version}`, [info.release_url]);
    } catch {
      // silent fail — no network or API error
    }
  }

  return { updateInfo, checkForUpdate };
}
