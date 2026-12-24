import { computed, ref } from "vue";
import { invoke } from "./useProgress";
import { showMailToast } from "./useToast";
import { useI18n } from "./useI18n";
import { checkReminders } from "./mailTools";
import type { DraftKey, MailError, MailOutgoing, PendingSend } from "@/types/mail";

export function createOutbox(
  restore: (o: MailOutgoing, draft: DraftKey | null) => void,
  delivered: (d: DraftKey | null) => Promise<void>,
  fail: (title: string, e: unknown) => void,
  hasComposer: () => boolean,
  status: (text: string) => void,
) {
  const { i18n } = useI18n();
  const outbox = ref<PendingSend[]>([]);
  const time = ref(Date.now());
  const nextSend = computed(() => outbox.value.find(o => o.status === "waiting"));
  const seconds = computed(() => Math.max(0, Math.ceil(((nextSend.value?.due ?? 0) - time.value) / 1000)));
  const active = new Set<number>();
  let version = 0;
  let retryAfter = 0;
  async function refreshOutbox() {
    const id = ++version;
    try {
      const list = await invoke<PendingSend[]>("mail_outbox");
      if (id === version) {
        outbox.value = list;
        retryAfter = 0;
      }
    } catch (e) {
      if (id === version) retryAfter = Date.now() + 5000;
      throw e;
    }
  }
  async function enqueue(letter: MailOutgoing, draft: DraftKey | null, due = 0) {
    const key = draft && { account: draft.account, folder: draft.folder, uid: draft.uid, message_id: draft.message_id };
    await invoke("mail_enqueue", { letter, due, draft: key });
    time.value = Date.now();
    // Отказ обновления списка после успешной записи не должен вести к повторной отправке.
    await refreshOutbox().catch(e => fail(i18n.value.mail.work.outbox, e));
  }
  async function cancelSend(item: PendingSend) {
    if (active.has(item.id) || item.status === "sending") return;
    active.add(item.id);
    try {
      // Пока пишут другое письмо, оставляем отменённое на диске в исходящих.
      if (hasComposer()) {
        if (item.status === "waiting") {
          await invoke("mail_pause_send", { id: item.id });
          item.status = "paused";
          status(i18n.value.mail.work.paused);
        }
        return;
      }
      const o = await invoke<MailOutgoing>("mail_cancel_send", { id: item.id });
      restore(o, item.draft);
    } catch (e) {
      fail(i18n.value.mail.work.cancelSend, e);
    } finally {
      active.delete(item.id);
      await refreshOutbox().catch(e => fail(i18n.value.mail.work.outbox, e));
    }
  }
  async function tick() {
    time.value = Date.now();
    if (!hasComposer()) checkReminders(time.value);
    if (retryAfter) {
      if (retryAfter <= time.value) {
        retryAfter = Infinity;
        await refreshOutbox().catch(() => {});
      }
      return;
    }
    const item = nextSend.value;
    if (!item || item.due > time.value || active.has(item.id)) return;
    const t = i18n.value.mail;
    active.add(item.id);
    item.status = "sending";
    try {
      const warning = await invoke<MailError | null>("mail_deliver", { id: item.id });
      if (warning) showMailToast({ title: t.sent, text: t.sentNoCopy + "\n" + warning.message, kind: "warning", timeout: 12000 });
      await delivered(item.draft);
    } catch (e) {
      item.status = "failed";
      fail(t.failed.send + ". " + t.work.uncertain, e);
    } finally {
      active.delete(item.id);
      await refreshOutbox().catch(e => fail(t.work.outbox, e));
    }
  }
  async function startOutbox() {
    await refreshOutbox().catch(e => fail(i18n.value.mail.work.outbox, e));
    void tick();
    setInterval(() => void tick(), 500);
  }
  return { outbox, nextSend, seconds, refreshOutbox, enqueue, cancelSend, startOutbox };
}
