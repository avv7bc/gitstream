<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import MailIcon from "@/components/mail/MailIcon.vue";
import { useI18n } from "@/composables/useI18n";
import type { SqlEngine } from "@/utils/sourceTree";
import { columnTypes } from "@/utils/sqlStudio";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ engine: SqlEngine; disabled?: boolean }>();
const value = defineModel<string>({ required: true });
const { i18n } = useI18n();
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const id = useId();
const filter = ref("");
const options = computed(() => columnTypes[props.engine].filter(type => type.toLowerCase().includes(filter.value)));
const open = ref(false);
const active = ref(-1);
const position = ref({});

function close() {
  open.value = false;
}

function revealActive() {
  list.value?.children[active.value]?.scrollIntoView({ block: "nearest" });
}

function show(query = "") {
  if (props.disabled || !input.value) return;
  input.value.focus();
  filter.value = query.trim().toLowerCase();
  open.value = options.value.length > 0;
  if (!open.value) return;
  const current = options.value.findIndex(type => type.toLowerCase() === (query || value.value).toLowerCase());
  active.value = current >= 0 ? current : filter.value ? 0 : -1;
  nextTick(() => {
    if (!input.value || !open.value) return;
    const rect = input.value.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const above = below < 224 && rect.top > below;
    const width = Math.max(160, rect.width);
    position.value = {
      left: Math.max(4, Math.min(rect.left, window.innerWidth - width - 4)) + "px",
      width: width + "px",
      top: above ? "auto" : rect.bottom + 3 + "px",
      bottom: above ? window.innerHeight - rect.top + 3 + "px" : "auto",
      maxHeight: Math.min(216, (above ? rect.top : below) - 8) + "px",
    };
    nextTick(revealActive);
  });
}

function choose(type: string) {
  value.value = type;
  close();
}

function onKey(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const down = event.key === "ArrowDown";
    if (!open.value) show();
    const count = options.value.length;
    if (active.value < 0) active.value = down ? 0 : count - 1;
    else if (!event.altKey) active.value = (active.value + (down ? 1 : -1) + count) % count;
    nextTick(revealActive);
  } else if (open.value && event.key === "Enter" && active.value >= 0) {
    choose(options.value[active.value]);
  } else if (open.value && event.key === "Escape") {
    close();
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  const outside = (e: Event) => {
    const target = e.target as Node;
    if (!input.value?.parentElement?.contains(target) && !list.value?.contains(target)) close();
  };
  window.addEventListener("resize", close);
  document.addEventListener("scroll", outside, true);
  document.addEventListener("pointerdown", outside, true);
  cleanup(() => {
    window.removeEventListener("resize", close);
    document.removeEventListener("scroll", outside, true);
    document.removeEventListener("pointerdown", outside, true);
  });
});
</script>

<template>
  <div class="type-combo">
    <input ref="input" v-bind="$attrs" v-model="value" class="form-input" role="combobox"
      autocomplete="off" spellcheck="false" :disabled="disabled" :aria-label="i18n.studio.fieldType"
      aria-autocomplete="list" :aria-expanded="open" :aria-controls="open ? id : undefined"
      :aria-activedescendant="open && active >= 0 ? id + '-' + active : undefined"
      @click="show()" @input="show(($event.target as HTMLInputElement).value)" @keydown="onKey" @blur="close" />
    <button type="button" tabindex="-1" :disabled="disabled" :aria-label="i18n.studio.fieldType"
      :aria-expanded="open" aria-haspopup="listbox" @mousedown.prevent @click="open ? close() : show()">
      <MailIcon name="down" />
    </button>
    <Teleport to="body">
      <div v-if="open" :id="id" ref="list" role="listbox" :aria-label="i18n.studio.fieldType"
        class="type-options" :style="position" @mousedown.prevent>
        <div v-for="(type, index) in options" :id="id + '-' + index" :key="type" role="option"
          :aria-selected="value === type" :class="{ active: index === active }"
          @mousemove="active = index" @click="choose(type)">
          {{ type }}<MailIcon v-if="value === type" name="check" />
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.type-combo { position: relative; min-width: 0; }
.type-combo input.form-input { padding-right: 32px !important; }
.type-combo button {
  position: absolute; inset: 1px 1px 1px auto; width: 28px; display: grid; place-items: center;
  color: var(--text-secondary); border-left: 1px solid var(--border); border-radius: 0 var(--radius) var(--radius) 0;
}
.type-combo button:disabled { opacity: .5; cursor: default; }
.type-combo button:hover:enabled, .type-combo button[aria-expanded="true"] { color: var(--accent); background: var(--bg-hover); }
.type-options {
  position: fixed; z-index: 1000; overflow: auto; overscroll-behavior: contain; padding: 3px;
  background: var(--bg-secondary); border: 1px solid var(--border); border-radius: var(--radius);
  box-shadow: 0 4px 16px rgba(0,0,0,.3); font-size: var(--font-size-sm); color: var(--text-primary);
}
.type-options [role="option"] {
  display: flex; align-items: center; justify-content: space-between; padding: 5px 7px;
  border-radius: var(--radius); cursor: pointer; white-space: nowrap;
}
.type-options .active { background: var(--bg-active); }
.type-options .mi { color: var(--accent); }
</style>
