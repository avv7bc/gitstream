<script setup lang="ts">
// Тело письма. HTML уже очищен в Rust (src-tauri/src/mail/parse.rs); shadow root
// не даёт стилям письма задеть интерфейс и наоборот.
import { onMounted, ref, watch } from "vue";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { parsePeople } from "@/utils/mailThreads";
import type { MailPerson } from "@/types/mail";

const props = defineProps<{ html: string; paper: boolean }>();
const emit = defineEmits<{ write: [to: MailPerson[]] }>();
const { i18n } = useI18n();
const host = ref<HTMLElement | null>(null);
let root: ShadowRoot | null = null;

const STYLE = `
  :host { display: block; contain: content; overflow-x: auto; }
  .m { font: 13.5px/1.6 var(--font-sans, sans-serif); color: var(--text-primary); overflow-wrap: anywhere; }
  .m.paper { background: #fff; color: #1b1f27; padding: 16px 18px; border-radius: 4px; }
  .m > :first-child { margin-top: 0; } .m > :last-child { margin-bottom: 0; }
  a { color: var(--accent); cursor: pointer; } .paper a { color: #1f5fc4; }
  img { max-width: 100%; height: auto; } table { max-width: 100%; }
  pre, code { font-family: var(--font-mono, monospace); font-size: 12.5px; white-space: pre-wrap; }
  blockquote { margin: 8px 0; padding-left: 10px; border-left: 2px solid var(--border); color: var(--text-secondary); }
  .paper blockquote { border-color: #c9ced8; color: #4a5361; }
  summary { cursor: pointer; width: fit-content; margin: 8px 0; padding: 1px 8px; border-radius: 4px; font-size: 12px; list-style: none; background: color-mix(in srgb, currentColor 9%, transparent); }
  summary::-webkit-details-marker { display: none; }
  summary:focus-visible, a:focus-visible { outline: 2px solid var(--accent); }
`;

function draw() {
  if (!root) return;
  const style = document.createElement("style");
  style.textContent = STYLE;
  const box = document.createElement("div");
  box.className = props.paper ? "m paper" : "m";
  box.innerHTML = props.html;
  // Последняя цитата верхнего уровня — предыдущее письмо, сворачиваем.
  const quotes = [...box.querySelectorAll("blockquote, .gmail_quote")].filter((q) => !q.parentElement?.closest("blockquote, .gmail_quote"));
  const last = quotes[quotes.length - 1];
  if (last && (box.textContent ?? "").trim() !== (last.textContent ?? "").trim()) {
    const d = document.createElement("details");
    const s = document.createElement("summary");
    s.textContent = i18n.value.mail.showQuote;
    d.addEventListener("toggle", () => { s.textContent = d.open ? i18n.value.mail.hideQuote : i18n.value.mail.showQuote; });
    last.replaceWith(d);
    d.append(s, last);
  }
  root.replaceChildren(style, box);
}

function onClick(e: Event) {
  const a = (e.composedPath()[0] as HTMLElement | null)?.closest?.("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^mailto:/i.test(href)) {
    let to = href.slice(7).split("?")[0];
    try { to = decodeURIComponent(to); } catch { /* как есть */ }
    emit("write", parsePeople(to));
  } else if (/^https?:\/\//i.test(href)) void invoke("open_url", { url: href }).catch(() => undefined);
}

onMounted(() => {
  root = host.value!.attachShadow({ mode: "open" });
  root.addEventListener("click", onClick);
  root.addEventListener("auxclick", (e) => e.preventDefault());
  draw();
});
watch(() => [props.html, props.paper], draw);
</script>

<template><div ref="host" class="mail-html" /></template>
