<script setup lang="ts">
// Письма, в которых упомянут коммит, — в деталях коммита.
import { computed } from "vue";
import { useMail } from "@/composables/useMail";
import { useI18n } from "@/composables/useI18n";
import { messageKey, shortDate } from "@/utils/mailThreads";
import MailAvatar from "./MailAvatar.vue";
import { useRepo } from "@/composables/useRepo";
import type { CommitInfo } from "@/types";
const props = defineProps<{ commit: CommitInfo }>();
const { repoPath } = useRepo();
const { lettersAbout, openMessage } = useMail();
const { i18n, locale } = useI18n();
const list = computed(() => lettersAbout(props.commit, repoPath.value));
</script>

<template>
  <div v-if="list.length" class="mail-commit-letters">
    <h3>{{ i18n.mail.correspondence }}</h3>
    <button v-for="m in list" :key="messageKey(m)" class="mail-row flush" @click="openMessage(m)"><MailAvatar :person="m.from" :size="18" /><span class="mail-ell">{{ m.subject || i18n.mail.noSubject }}</span><time class="mail-date">{{ shortDate(m.date, locale) }}</time></button>
  </div>
</template>
