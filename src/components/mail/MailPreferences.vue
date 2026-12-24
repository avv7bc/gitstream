<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import { cacheSizes, fullSyncHours, mailIntervals, readDelays, syncWindows } from "@/utils/mailPreferences";
import MailIcon from "./MailIcon.vue";

defineProps<{ section: string }>();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const labels = computed(() => t.value.preferences);
const { prefs, accounts, settingsAccount, showWizard, laneColor, savingDays, setDefaultDays } = useMail();
</script>

<template>
  <div class="mail-preferences">
    <template v-if="section === 'mail-sync'">
      <label><input v-model="prefs.auto" type="checkbox">{{ labels.auto }}</label>
      <label><input v-model="prefs.idle" :disabled="!prefs.auto" type="checkbox">{{ labels.idle }}</label>
      <label>{{ labels.interval }}
        <select v-model.number="prefs.minutes" class="vs-select" :disabled="!prefs.auto">
          <option v-for="n in mailIntervals" :key="n" :value="n">{{ n }} {{ i18n.settings.minutes }}</option>
        </select>
      </label>
      <label><input v-model="prefs.startup" :disabled="!prefs.auto" type="checkbox">{{ labels.startup }}</label>
      <label><input v-model="prefs.background" :disabled="!prefs.auto" type="checkbox">{{ labels.background }}</label>
      <label>{{ labels.days }}
        <select :value="prefs.days" class="vs-select" :disabled="savingDays" @change="setDefaultDays(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="n in syncWindows" :key="n" :value="n">{{ t[`days${n}`] }}</option>
        </select>
      </label>
      <label>{{ labels.full }}
        <select v-model.number="prefs.fullHours" class="vs-select">
          <option v-for="n in fullSyncHours" :key="n" :value="n">{{ n }} {{ labels.hours }}</option>
        </select>
      </label>
      <label>{{ labels.cache }}
        <select v-model.number="prefs.cacheMb" class="vs-select">
          <option v-for="n in cacheSizes" :key="n" :value="n">{{ n }} {{ labels.mb }}</option>
        </select>
      </label>
      <label><input v-model="prefs.offline" type="checkbox">{{ labels.offline }}</label>
      <label><input v-model="prefs.attachments" :disabled="!prefs.offline" type="checkbox">{{ labels.attachments }}</label>
      <div class="mail-dim">{{ labels.cacheHint }}</div>
      <label><input v-model="prefs.notify" type="checkbox">{{ t.notify }}</label>
    </template>
    <template v-else-if="section === 'mail-reading'">
      <label><input v-model="prefs.markRead" type="checkbox">{{ labels.markRead }}</label>
      <label>{{ labels.delay }}
        <select v-model.number="prefs.delay" class="vs-select" :disabled="!prefs.markRead">
          <option v-for="n in readDelays" :key="n" :value="n">{{ n ? n + ' ' + i18n.settings.sec : labels.immediate }}</option>
        </select>
      </label>
      <label><input v-model="prefs.threaded" type="checkbox">{{ labels.threaded }}</label>
      <label>{{ labels.format }}
        <select v-model="prefs.html" class="vs-select">
          <option :value="true">HTML</option><option :value="false">{{ labels.plain }}</option>
        </select>
      </label>
      <label>{{ labels.density }}
        <select v-model="prefs.density" class="vs-select">
          <option value="cozy">{{ t.cozy }}</option><option value="compact">{{ t.compact }}</option>
        </select>
      </label>
    </template>
    <template v-else-if="section === 'mail-images'">
      <label>{{ labels.images }}
        <select v-model="prefs.images" class="vs-select">
          <option value="ask">{{ labels.ask }}</option><option value="always">{{ labels.always }}</option>
        </select>
      </label>
      <div v-if="prefs.trusted.length" class="mail-dim">{{ labels.exceptions }}</div>
      <div v-for="(email, index) in prefs.trusted" :key="email" class="mail-line">
        <span class="mail-ell mail-grow" :title="email">{{ email }}</span>
        <button class="btn btn-secondary small" v-tooltip="labels.revoke + ' · ' + email" @click="prefs.trusted.splice(index, 1)">{{ labels.revoke }}</button>
      </div>
    </template>
    <template v-else-if="section === 'mail-accounts'">
      <button v-for="a in accounts" :key="a.id" class="btn btn-secondary account" v-tooltip="t.accountSettingsTitle + ' · ' + a.email" @click="settingsAccount = a.id">
        <MailIcon name="mail" :style="{ color: laneColor(a.id) }" />
        <span class="mail-ell">{{ a.name }}</span><span v-if="a.email !== a.name" class="mail-dim mail-ell">{{ a.email }}</span>
        <MailIcon name="settings" />
      </button>
      <button class="btn btn-secondary add" v-tooltip="t.addTitle" @click="showWizard()"><MailIcon name="plus" />{{ t.addAccount }}</button>
    </template>
  </div>
</template>

<style scoped>
.mail-preferences { display: grid; gap: 9px; max-width: 520px; font-size: var(--font-size-sm); }
label { display: flex; align-items: center; gap: 9px; cursor: pointer; }
input { accent-color: var(--accent); }
select.vs-select { margin-left: auto; width: min(52%, 200px); min-width: 0; }
label:has(:disabled) { opacity: .55; cursor: default; }
.account { width: 100%; justify-content: flex-start; }
.account .mi:last-child { margin-left: auto; }
.add { justify-self: start; }
</style>
