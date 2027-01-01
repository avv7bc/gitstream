<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { open, save as saveFile } from "@tauri-apps/plugin-dialog";
import { forgetSqlLog, useSqlLog } from "@/composables/useSqlLog";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import { cancelSql, canShareSsh, disconnectSql, executeSql, probeSsh, saveSqlPassword, sqlEngineNames, useSqlSources } from "@/composables/useSqlSources";
import type { SqlEngine, SqlNode, SqlProfile } from "@/utils/sourceTree";

const props = defineProps<{ node?: SqlNode }>();
const emit = defineEmits<{ close: []; save: [node: SqlNode] }>();

const { i18n } = useI18n();
const { dragStyle, onDragStart } = useDraggable();
const { sqlModalBusy } = useSqlSources();
const existing = props.node?.profile;
const id = existing?.id ?? crypto.randomUUID();
const log = useSqlLog(id);
const engine = ref<SqlEngine>(existing?.engine ?? "postgres");
const name = ref(props.node?.name ?? "");
const host = ref(existing?.host ?? "localhost");
const port = ref<number | "">(existing?.port ?? 5432);
const database = ref(existing?.database ?? "");
const user = ref(existing?.user ?? "");
const password = ref("");
const remember = ref(existing?.savedPassword ?? false);
const path = ref(existing?.path ?? "");
const secure = ref(existing?.security === "tls");
const readOnly = ref(existing?.readOnly ?? true);
const createIfMissing = ref(existing?.createIfMissing ?? false);
const sshEnabled = ref(!!existing?.ssh);
const sshHost = ref(existing?.ssh?.host ?? "");
const sshPort = ref<number | "">(existing?.ssh?.port ?? 22);
const sshUser = ref(existing?.ssh?.user ?? "");
const sshAuth = ref<NonNullable<SqlProfile["ssh"]>["auth"]>(existing?.ssh?.auth ?? "agent");
const sshKey = ref(existing?.ssh?.keyPath ?? "");
const forwardOnly = ref(existing?.ssh?.forwardOnly ?? false);
const tab = ref<"database" | "ssh">("database");
const testing = ref<"ssh" | "database" | null>(null);
const sshStatus = ref<"unchecked" | "success" | "error">("unchecked");
const sshLabel = computed(() => {
  const sql = i18n.value.sql;
  if (testing.value === "ssh") return sql.testing;
  if (sshStatus.value === "success") return sql.sshConnected;
  if (sshStatus.value === "error") return sql.sshFailed;
  return sql.sshUnchecked;
});
const saving = ref(false);
const input = ref<HTMLInputElement | null>(null);
let pending: string | null = null;
const databaseProbeTimeoutMs = 10_000;
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let saved = false;

const isFile = computed(() => engine.value === "sqlite");
const validPort = (value: number | "") => value !== "" && Number.isInteger(value) && value >= 1 && value <= 65535;
const databaseValid = computed(() => isFile.value ? !!path.value.trim()
  : !!host.value.trim() && validPort(port.value) && !!database.value.trim() && !!user.value.trim());
const sshValid = computed(() => !!sshHost.value.trim() && validPort(sshPort.value)
  && !!sshUser.value.trim() && (sshAuth.value !== "key" || !!sshKey.value.trim()));

watch([sshEnabled, sshHost, sshPort, sshUser, sshAuth, sshKey, forwardOnly, engine], () => {
  sshStatus.value = "unchecked";
  if (pending) cancelProbe();
}, { flush: "sync" });

function setEngine() {
  createIfMissing.value = false;
  port.value = engine.value === "clickhouse" ? 8123 : 5432;
  secure.value = false;
  database.value = engine.value === "clickhouse" ? "default" : "";
  user.value = engine.value === "clickhouse" ? "default" : "";
}

function setSecurity() {
  if (engine.value !== "clickhouse") return;
  if (secure.value && port.value === 8123) port.value = 8443;
  if (!secure.value && port.value === 8443) port.value = 8123;
}

function sshSettings(): NonNullable<SqlProfile["ssh"]> | null {
  if (!sshValid.value) {
    sshStatus.value = "error";
    tab.value = "ssh";
    log.notify({ kind: "warning", title: i18n.value.sql.sshRequired });
    return null;
  }
  return {
    host: sshHost.value.trim(), port: Number(sshPort.value), user: sshUser.value.trim(),
    auth: sshAuth.value, keyPath: sshAuth.value === "key" ? sshKey.value : undefined,
    forwardOnly: engine.value === "clickhouse" ? forwardOnly.value : undefined,
  };
}

function profile(forSave: boolean): SqlProfile | null {
  if (!databaseValid.value || (forSave && !name.value.trim())) {
    tab.value = "database";
    log.notify({ kind: "warning", title: i18n.value.sql.required });
    return null;
  }
  const ssh = sshEnabled.value ? sshSettings() : undefined;
  if (ssh === null) return null;
  return {
    id,
    engine: engine.value,
    host: isFile.value ? undefined : host.value.trim(),
    port: isFile.value ? undefined : Number(port.value),
    database: isFile.value ? undefined : database.value.trim(),
    user: isFile.value ? undefined : user.value.trim(),
    path: isFile.value ? path.value : undefined,
    createIfMissing: isFile.value ? createIfMissing.value : undefined,
    security: secure.value && !isFile.value ? "tls" : "off",
    readOnly: !isFile.value && readOnly.value,
    savedPassword: !isFile.value && (existing?.savedPassword ?? false),
    ssh,
  };
}

async function browse(target: "file" | "key") {
  try {
    const value = target === "file" && createIfMissing.value
      ? await saveFile({ defaultPath: path.value || "data.sqlite" })
      : await open({ multiple: false });
    if (typeof value !== "string") return;
    if (target === "file") path.value = value;
    else sshKey.value = value;
    cancelProbe();
  } catch (error) {
    log.notify({ kind: "error", title: i18n.value.sql.browse, text: String(error) });
  }
}

function finishProbe() {
  clearTimeout(probeTimer);
  probeTimer = undefined;
  pending = null;
  testing.value = null;
}

function cancelProbe() {
  if (!pending) return;
  const requestId = pending;
  finishProbe();
  void cancelSql(requestId).catch(() => undefined);
}

async function testConnection(target: "ssh" | "database") {
  if (testing.value || saving.value) return;
  const requestId = crypto.randomUUID();
  pending = requestId;
  testing.value = target;
  try {
    if (target === "ssh") {
      sshStatus.value = "unchecked";
      const ssh = sshSettings();
      if (!ssh) return;
      await probeSsh(ssh, requestId);
      if (pending !== requestId) return;
      sshStatus.value = "success";
      log.notify({ kind: "success", title: i18n.value.sql.sshConnected });
    } else {
      const settings = profile(false);
      if (!settings) return;
      // Include credential lookup and the TLS handshake, even if the driver never responds.
      probeTimer = setTimeout(() => {
        if (pending !== requestId) return;
        cancelProbe();
        log.notify({ kind: "error", title: i18n.value.sql.checkTimeout,
          text: i18n.value.sql.databaseTimeout.replace("{n}", String(databaseProbeTimeoutMs / 1000)) });
      }, databaseProbeTimeoutMs);
      await executeSql(settings, { kind: "probe", createIfMissing: settings.createIfMissing },
        requestId, { password: password.value || undefined });
      if (pending !== requestId) return;
      if (settings.ssh) sshStatus.value = "success";
      log.notify({ kind: "success", title: i18n.value.sql.databaseConnected });
    }
  } catch (error) {
    if (pending !== requestId) return;
    if (target === "ssh" || (sshEnabled.value && String(error).startsWith("SSH: "))) {
      sshStatus.value = "error";
    }
    log.notify({ kind: "error", title: target === "ssh" ? i18n.value.sql.sshFailed : i18n.value.sql.databaseFailed, text: String(error) });
  } finally {
    if (pending === requestId) finishProbe();
  }
}

async function save() {
  if (saving.value) return;
  cancelProbe();
  const settings = profile(true);
  if (!settings) return;
  saving.value = true;
  sqlModalBusy.value = true;
  try {
    if (!isFile.value) {
      settings.savedPassword = await saveSqlPassword(settings, password.value, remember.value);
    }
    saved = true;
    emit("save", { id, name: name.value.trim(), type: "sql", profile: settings });
    log.notify({ kind: "success", title: i18n.value.sql.profileSaved, text: name.value.trim() });
  } catch (error) {
    log.notify({ kind: "error", title: i18n.value.sql.settings, text: String(error) });
  } finally {
    saving.value = false;
    sqlModalBusy.value = false;
  }
}

onMounted(() => input.value?.focus());
onUnmounted(() => {
  cancelProbe();
  if (!props.node && !saved) forgetSqlLog(id);
  if (!props.node || saved) void disconnectSql(id).catch(() => undefined);
});
</script>

<template>
  <div class="modal-overlay" @click.self="!saving && $emit('close')">
    <form class="modal-dialog sql-settings" :style="dragStyle" novalidate @submit.prevent="save" @input="cancelProbe">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ node ? i18n.sql.settings : i18n.sql.add }}</h3>
        <button type="button" class="close-btn" :disabled="saving" :aria-label="i18n.toast.close" @click="$emit('close')">×</button>
      </div>
      <div class="panel-title-bar">
        <div class="panel-tabs sql-settings-tabs" role="group" :aria-label="i18n.sql.settings">
          <button type="button" class="panel-tab" :class="{ active: tab === 'database' }" :aria-pressed="tab === 'database'" @click="tab = 'database'">{{ i18n.sql.connection }}</button>
          <button type="button" class="panel-tab" :class="{ active: tab === 'ssh' }" :aria-pressed="tab === 'ssh'" @click="tab = 'ssh'">
            SSH<span v-if="sshEnabled" class="sql-dot" :data-status="sshStatus" role="img" :aria-label="sshLabel" />
          </button>
        </div>
      </div>
      <div class="dialog-body sql-settings-fields">
        <template v-if="tab === 'database'">
          <div class="sql-field-pair">
            <label><span class="form-label">{{ i18n.sql.name }}</span><input class="form-input" ref="input" v-model="name" required /></label>
            <label><span class="form-label">{{ i18n.sql.engine }}</span>
              <select class="form-select" v-model="engine" :disabled="!!node" @change="setEngine">
                <option v-for="(label, kind) in sqlEngineNames" :key="kind" :value="kind">{{ label }}</option>
              </select>
            </label>
          </div>
          <template v-if="isFile">
            <label><span class="form-label">{{ sshEnabled ? i18n.sql.remoteFile : i18n.sql.localFile }}</span>
              <span class="sql-input-action">
                <input class="form-input" v-model="path" spellcheck="false" :placeholder="sshEnabled ? '/srv/data.sqlite' : 'data.sqlite'" required />
                <button v-if="!sshEnabled" type="button" class="btn btn-secondary btn-browse" @click="browse('file')">{{ i18n.sql.browse }}</button>
              </span>
            </label>
          </template>
          <template v-else>
            <div class="sql-field-pair wide">
              <label><span class="form-label">{{ i18n.sql.host }}</span><input class="form-input" v-model="host" spellcheck="false" required /></label>
              <label><span class="form-label">{{ i18n.sql.port }}</span><input class="form-input" v-model.number="port" type="number" min="1" max="65535" required /></label>
            </div>
            <div class="sql-field-pair">
              <label><span class="form-label">{{ i18n.sql.connection }}</span><input class="form-input" v-model="database" spellcheck="false" required /></label>
              <label><span class="form-label">{{ i18n.sql.user }}</span><input class="form-input" v-model="user" autocomplete="off" spellcheck="false" required /></label>
            </div>
            <label><span class="form-label">{{ i18n.sql.password }}</span>
              <input class="form-input" v-model="password" type="password" autocomplete="new-password" :placeholder="existing?.savedPassword ? i18n.sql.passwordStored : undefined" />
            </label>
            <label class="checkbox-label"><input v-model="remember" type="checkbox" />{{ i18n.sql.remember }}</label>
            <label class="checkbox-label">
              <input v-model="secure" type="checkbox" @change="setSecurity" />
              {{ engine === "clickhouse" ? i18n.sql.https : i18n.sql.tls }}
            </label>
          </template>
          <label v-if="isFile" class="checkbox-label">
            <input v-model="createIfMissing" type="checkbox" />{{ i18n.sql.createIfMissing }}
          </label>
          <label v-else class="checkbox-label">
            <input v-model="readOnly" type="checkbox" />{{ i18n.sql.readOnly }}
          </label>
        </template>
        <template v-else>
          <label class="checkbox-label"><input v-model="sshEnabled" type="checkbox" />{{ isFile ? i18n.sql.onSshHost : i18n.sql.tunnel }}</label>
          <template v-if="sshEnabled">
            <div class="sql-field-pair wide">
              <label><span class="form-label">{{ i18n.sql.sshHost }}</span><input class="form-input" v-model="sshHost" spellcheck="false" required /></label>
              <label><span class="form-label">{{ i18n.sql.sshPort }}</span><input class="form-input" v-model.number="sshPort" type="number" min="1" max="65535" required /></label>
            </div>
            <div class="sql-field-pair">
              <label><span class="form-label">{{ i18n.sql.sshUser }}</span><input class="form-input" v-model="sshUser" autocomplete="off" required /></label>
              <label><span class="form-label">{{ i18n.sql.sshAuth }}</span>
                <select class="form-select" v-model="sshAuth">
                  <option value="agent">SSH Agent</option>
                  <option value="key">{{ i18n.sql.sshKey }}</option>
                  <option value="password">{{ i18n.sql.sshPassword }}</option>
                </select>
              </label>
            </div>
            <label v-if="sshAuth === 'key'"><span class="form-label">{{ i18n.sql.sshKey }}</span>
              <span class="sql-input-action">
                <input class="form-input" v-model="sshKey" placeholder="~/.ssh/id_ed25519" spellcheck="false" required />
                <button type="button" class="btn btn-secondary btn-browse" @click="browse('key')">{{ i18n.sql.browse }}</button>
              </span>
            </label>
            <template v-if="engine === 'clickhouse' && canShareSsh">
              <label class="checkbox-label"><input v-model="forwardOnly" type="checkbox" />{{ i18n.sql.forwardOnly }}</label>
              <p class="sql-help">{{ i18n.sql.clickhouseSsh }}</p>
            </template>
            <p class="sql-help">{{ i18n.sql.sshPrompt }}</p>
            <p v-if="isFile" class="sql-help">{{ i18n.sql.sqliteSsh }}</p>
          </template>
        </template>
      </div>
      <div class="dialog-footer sql-settings-footer">
        <button v-if="sshEnabled" type="button" class="btn btn-secondary sql-test-ssh" :disabled="!!testing || saving" @click="testConnection('ssh')">
          {{ testing === 'ssh' ? i18n.sql.testing : i18n.sql.testSsh }}
        </button>
        <button type="button" class="btn btn-secondary sql-test" :disabled="testing === 'ssh' || saving"
          @click="testing === 'database' ? cancelProbe() : testConnection('database')">
          {{ testing === 'database' ? i18n.sql.stopTest : i18n.sql.test }}
        </button>
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="$emit('close')">{{ i18n.mail.cancel }}</button>
        <button type="submit" class="btn btn-primary" :disabled="saving">{{ i18n.mail.save }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.sql-settings { width: min(540px, calc(100vw - 28px)); }
.sql-dot { display: inline-block; margin-left: 6px; width: 6px; height: 6px; border-radius: 50%; background: var(--text-muted); vertical-align: middle; }
.sql-dot[data-status="success"] { background: var(--green); }
.sql-dot[data-status="error"] { background: var(--red); }
.sql-settings-fields { display: grid; align-content: start; gap: 10px; min-height: 0; }
.sql-settings-fields label { min-width: 0; }
.sql-settings-fields label:not(.checkbox-label) { display: grid; align-content: start; }
.sql-settings-fields :is(.form-input, .form-select) { min-width: 0; font-size: var(--font-size-sm); padding-block: 0; }
.sql-field-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.sql-field-pair.wide { grid-template-columns: minmax(0, 1fr) 92px; }
.sql-input-action { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sql-input-action button { flex-shrink: 0; }
.sql-help { margin: 0; font-size: var(--font-size-sm); overflow-wrap: anywhere; color: var(--text-secondary); }
.sql-settings-footer { flex-wrap: wrap; }
.sql-test { margin-right: auto; }
</style>
