import { computed, ref, shallowRef, watch, type Ref } from "vue";
import { invoke } from "./useProgress";
import { matchQuery } from "@/utils/mailThreads";
import type { MailBody, MailMessage } from "@/types/mail";

type Hit = [string, string, number, string[]];
export function useMailSearch(query: Ref<string>, messages: Ref<MailMessage[]>, opened: (m: MailMessage) => MailBody | undefined) {
  const terms = computed(() => [...new Set(query.value.trim().toLowerCase().split(/\s+/)
    .filter(w => w && !/^(from|to|is|subject|has|after|before):/.test(w)))]);
  const searching = ref(false);
  const searchError = ref("");
  const hits = shallowRef(new Map<string, Set<string>>());
  watch([query, messages], ([raw], previous, cleanup) => {
    const words = terms.value;
    if (previous[0] !== raw) hits.value = new Map();
    searchError.value = "";
    searching.value = words.length > 0;
    if (!words.length) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = await invoke<Hit[]>("mail_search", { terms: words });
        if (live) hits.value = new Map(result.map(([a, f, u, terms]) => [JSON.stringify([a, f, u]), new Set(terms)]));
      } catch (e) {
        if (live) searchError.value = String((e as Error)?.message ?? e);
      } finally {
        if (live) searching.value = false;
      }
    }, 180);
    cleanup(() => { live = false; clearTimeout(timer); });
  }, { flush: "sync" });
  function matches(m: MailMessage) {
    if (!terms.value.length) return matchQuery(m, query.value);
    const indexed = hits.value.get(JSON.stringify([m.account, m.folder, m.uid]));
    if (matchQuery(m, query.value, indexed)) return true;
    // Большие письма могут оставаться только в памяти до вытеснения.
    const body = opened(m);
    if (!body) return false;
    const found = new Set(indexed);
    const names = body.attachments.map(a => a.name.toLowerCase());
    const text = body.text.toLowerCase();
    for (const word of terms.value) {
      const file = word.startsWith("filename:");
      if ((!file && text.includes(word)) || names.some(n => n.includes(file ? word.slice(9) : word))) found.add(word);
    }
    return matchQuery(m, query.value, found);
  }
  function invalidate(key: string) {
    hits.value.delete(key);
  }
  return { matches, searching, searchError, invalidate };
}
