<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { useDraggable } from "@/composables/useDraggable";
import { useI18n } from "@/composables/useI18n";
import DialogSubtitle from "./DialogSubtitle.vue";
import DialogFooterCmd from "./DialogFooterCmd.vue";
import { gitCmd, firstLine } from "./dialogParts";

const props = defineProps<{
  target: { oid: string; subject: string } | null;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [payload: { name: string; message: string | null; force: boolean }];
}>();

const name = ref("");
const message = ref("");
const force = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);
const { dragStyle, onDragStart } = useDraggable();
const { i18n } = useI18n();

// git ref name rules (subset): non-empty, no whitespace or ~^:?*[\, no leading '-'
const INVALID = /[\s~^:?*[\\]/;
const canCreate = computed(() => {
  const t = name.value.trim();
  return t.length > 0 && !t.startsWith("-") && !INVALID.test(t);
});

const targetLabel = computed(() =>
  props.target
    ? `${props.target.oid.slice(0, 9)} ${props.target.subject}`
    : "HEAD",
);

// Превью команды (опциональный хук скина) — как create_tag в mutation.rs.
const footerCmd = computed(() => {
  if (!canCreate.value) return null;
  const msg = message.value.trim() ? firstLine(message.value) : null;
  return gitCmd("tag", force.value && "-f", msg && "-a", msg && "-m", msg, name.value.trim(),
    props.target ? props.target.oid.slice(0, 7) : null);
});

function submit() {
  if (!canCreate.value) return;
  emit("confirm", {
    name: name.value.trim(),
    message: message.value.trim() ? message.value : null,
    force: force.value,
  });
}

onMounted(() => {
  inputRef.value?.focus();
});
</script>

<template>
  <div class="modal-overlay" @click.self="$emit('close')" @keydown.escape="$emit('close')" tabindex="-1">
    <div class="modal-dialog add-tag-dialog" :style="dragStyle">
      <div class="dialog-header" @mousedown="onDragStart">
        <h3>{{ i18n.dialog.addTag.title }}</h3>
        <DialogSubtitle />
        <button class="close-btn" @click="$emit('close')">
          <svg width="14" height="14" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>
        </button>
      </div>

      <div class="dialog-body">
        <p class="dialog-subhint">{{ i18n.dialog.addTag.pointsTo }} <b>{{ targetLabel }}</b></p>

        <div class="form-group">
          <label class="form-label" for="add-tag-name">{{ i18n.dialog.addTag.nameLabel }}</label>
          <input
            id="add-tag-name"
            ref="inputRef"
            v-model="name"
            class="form-input"
            type="text"
            placeholder="v1.0.0"
            @keydown.enter="submit"
            @keydown.escape="$emit('close')"
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="add-tag-msg">{{ i18n.dialog.addTag.msgLabel }}</label>
          <textarea
            id="add-tag-msg"
            v-model="message"
            class="form-input add-tag-msg"
            rows="3"
            @keydown.escape="$emit('close')"
          />
        </div>

        <label class="add-tag-force">
          <input type="checkbox" v-model="force" />
          Force (overwrite if tag exists)
        </label>
      </div>

      <div class="dialog-footer">
        <DialogFooterCmd :cmd="footerCmd" />
        <button class="btn btn-secondary" @click="$emit('close')">{{ i18n.dialog.addTag.cancel }}<kbd class="btn-kbd" aria-hidden="true">Esc</kbd></button>
        <button class="btn btn-primary" :disabled="!canCreate" @click="submit">
          {{ i18n.dialog.addTag.add }}<kbd class="btn-kbd" aria-hidden="true">↵</kbd>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.add-tag-dialog {
  width: 420px;
}
.dialog-subhint {
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  margin-bottom: 12px;
}
.add-tag-msg {
  resize: vertical;
  font-family: inherit;
}
.add-tag-force {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  margin-top: 4px;
}
</style>
