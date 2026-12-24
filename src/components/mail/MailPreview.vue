<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useMail, mailError } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import type { MailMessage } from "@/types/mail";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ letter: MailMessage; index: number | null }>();
const emit = defineEmits<{ close: [] }>();
const { attachment, loadBody } = useMail();
const { i18n } = useI18n();
const t = computed(() => i18n.value.mail);
const name = ref(props.letter.subject);
const image = ref("");
const text = ref("");
const error = ref("");
const loading = ref(true);
const patchLines = computed(() => {
  if (text.value.length > 500000 || (props.index !== null && !/\.(patch|diff)$/i.test(name.value))) return null;
  return text.value.split("\n").map(line => ({
    line, style: /^(diff --git|@@|--- |\+\+\+ )/.test(line) ? "heading" :
      line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "",
  }));
});
const canvas = ref<HTMLCanvasElement>();
const page = ref(1);
const pages = ref(0);
let pdf: PDFDocumentProxy | undefined;
let task: PDFDocumentLoadingTask | undefined;
let rendering: RenderTask | undefined;
let closed = false;
async function draw(n: number) {
  if (!pdf || !canvas.value || rendering || n < 1 || n > pages.value) return;
  loading.value = true;
  try {
    page.value = n;
    const p = await pdf.getPage(n);
    if (closed) return;
    const { width, height } = p.getViewport({ scale: 1 });
    const viewport = p.getViewport({ scale: Math.min(2, 2200 / Math.max(width, height)) });
    canvas.value.width = viewport.width;
    canvas.value.height = viewport.height;
    rendering = p.render({ canvas: canvas.value, viewport });
    await rendering.promise;
  } catch (e) {
    if (!closed) error.value = mailError(e).message;
  } finally { rendering = undefined; loading.value = false; }
}
onMounted(async () => {
  try {
    if (props.index === null) {
      text.value = (await loadBody(props.letter)).text;
      return;
    }
    const file = await attachment(props.letter, props.index);
    if (closed) return;
    name.value = file.name;
    const ext = name.value.toLowerCase().split(".").pop() ?? "";
    if (["png","jpeg","jpg","webp","gif"].includes(ext)) {
      image.value = "data:image/" + (ext === "jpg" ? "jpeg" : ext) + ";base64," + file.data;
      return;
    }
    const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0));
    if (ext === "pdf") {
      const [lib, worker] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]);
      if (closed) return;
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      task = lib.getDocument({ data: bytes, isEvalSupported: false, maxImageSize: 16000000, useSystemFonts: true });
      pdf = await task.promise;
      pages.value = pdf.numPages;
      await nextTick();
      await draw(1);
    } else if (["patch","diff","md","txt","csv","json","log","xml","yaml","yml","rs","js","ts","py","html","css"].includes(ext)) {
      text.value = new TextDecoder().decode(bytes);
    } else error.value = t.value.work.noPreview;
  } catch (e) {
    error.value = mailError(e).message;
  } finally { loading.value = false; }
});
onUnmounted(() => { closed = true; rendering?.cancel(); void task?.destroy(); });
</script>

<template>
  <div class="modal-overlay" @mousedown.self="emit('close')">
    <section class="modal-dialog mail-preview" role="dialog" aria-modal="true" :aria-label="t.work.preview">
      <div class="dialog-header">
        <h3 class="mail-ell">{{ name }}</h3>
        <button class="close-btn" v-tooltip="t.close" :aria-label="t.close" @click="emit('close')"><MailIcon name="x" /></button>
      </div>
      <div v-if="pages > 1" class="mail-line navigation">
        <button class="toolbar-btn" :disabled="loading || page === 1" v-tooltip="t.work.previous" @click="draw(page - 1)">{{ t.work.previous }}</button>
        {{ page }} / {{ pages }}
        <button class="toolbar-btn" :disabled="loading || page === pages" v-tooltip="t.work.next" @click="draw(page + 1)">{{ t.work.next }}</button>
      </div>
      <div class="dialog-body mail-scroll">
        <span v-if="loading" class="mail-spin" />
        <p v-if="error" class="mail-err">{{ error }}</p>
        <img v-else-if="image" :src="image" :alt="name" @error="error = t.work.noPreview">
        <canvas v-else-if="pages" ref="canvas" />
        <pre v-else-if="patchLines"><span v-for="({line,style},i) in patchLines" :key="i" :class="style">{{ line + '\n' }}</span></pre>
        <pre v-else>{{ text }}</pre>
      </div>
    </section>
  </div>
</template>

<style scoped>
.mail-preview { width: min(940px, 94vw); height: min(860px, 90vh); color: var(--text-primary); }
.navigation { justify-content: center; padding-top: 6px; font-size: var(--font-size-sm); }
canvas, img { display: block; max-width: 100%; margin: auto; }
.added { color: var(--green); }
.removed { color: var(--red); }
.heading { color: var(--accent); font-weight: 600; }
pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; font: var(--font-size-sm)/1.5 var(--font-mono); }
</style>
