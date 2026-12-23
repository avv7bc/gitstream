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
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; overflow-wrap: break-word; }
  .m a.image-link {
    display: inline-block; max-width: 100%; box-sizing: border-box; padding: 8px 14px;
    background: #2058b4; color: white; border-radius: 5px; font: 600 14px/1.45 sans-serif;
    text-decoration: none; text-align: center; overflow-wrap: anywhere;
  }
  .m a.image-link:hover { text-decoration: underline; }
  .image-caption { display: inline-block; color: inherit; font: 13px/1.5 sans-serif; }
  pre, code { font-family: var(--font-mono, monospace); font-size: 12.5px; white-space: pre-wrap; }
  blockquote { margin: 8px 0; padding-left: 10px; border-left: 2px solid var(--border); color: var(--text-secondary); }
  .paper blockquote { border-color: #c9ced8; color: #4a5361; }
  summary { cursor: pointer; width: fit-content; margin: 8px 0; padding: 1px 8px; border-radius: 4px; font-size: 12px; list-style: none; background: color-mix(in srgb, currentColor 9%, transparent); }
  summary::-webkit-details-marker { display: none; }
  summary:focus-visible, a:focus-visible { outline: 2px solid var(--accent); }
`;

// Очистка оставляет ссылку, alt и размеры, но убирает src внешней картинки.
// Ту же замену используем, если сервер не отдал разрешённую картинку.
function replaceImage(img: HTMLImageElement) {
  if (img.getAttribute("width") === "1" && img.getAttribute("height") === "1") {
    img.remove();
    return;
  }
  const link = img.closest<HTMLAnchorElement>("a[href]");
  const description = img.alt.trim() || img.title.trim();
  if (link && !link.textContent?.trim() && !link.querySelector("img[src]")) {
    const label = description || link.title.trim() || i18n.value.mail.preferences.openLink;
    let domain = "";
    try { domain = new URL(link.getAttribute("href")!).hostname; } catch { /* malformed URL */ }
    link.textContent = domain ? `${label} · ${domain}` : label;
    // Кнопки-картинки часто задают размер шрифта и высоту строки равными нулю.
    link.removeAttribute("style");
    link.className = "image-link";
    return;
  }
  if (!description) {
    img.remove();
    return;
  }
  const caption = document.createElement("span");
  caption.className = "image-caption";
  caption.textContent = description;
  caption.title = i18n.value.mail.preferences.image;
  img.replaceWith(caption);
}

function draw() {
  if (!root) return;
  const style = document.createElement("style");
  style.textContent = STYLE;
  const box = document.createElement("div");
  box.className = props.paper ? "m paper" : "m";
  // Шаблон инертен до переноса в документ. Сначала задаём политику Referer.
  const template = document.createElement("template");
  template.innerHTML = props.html;
  for (const img of template.content.querySelectorAll("img")) {
    if (!img.hasAttribute("src")) replaceImage(img);
    else {
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => {
        img.removeAttribute("src");
        replaceImage(img);
      }, { once: true });
    }
  }
  box.append(template.content);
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
  const href = a.getAttribute("href")?.trim() ?? "";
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
watch(() => [props.html, props.paper, i18n.value], draw);
</script>

<template><div ref="host" class="mail-html" /></template>
