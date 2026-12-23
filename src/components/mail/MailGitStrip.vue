<script setup lang="ts">
import { computed } from "vue";
import { invoke } from "@/composables/useProgress";
import { useI18n } from "@/composables/useI18n";
import { useMail } from "@/composables/useMail";
import type { MailMessage } from "@/types/mail";
import MailGitChip from "./MailGitChip.vue";
import MailIcon from "./MailIcon.vue";

const props = defineProps<{ letter: MailMessage }>();
defineEmits<{ repo: [] }>();
const { repoFor } = useMail();
const { i18n } = useI18n();
const g = computed(() => props.letter.git!);
const path = computed(() => repoFor(g.value));
const browse = () => g.value.url && void invoke("open_url", { url: g.value.url }).catch(() => undefined);
</script>

<template>
  <div class="mail-git">
    <MailIcon name="repo" /><b class="mail-ell">{{ g.slug }}</b><MailGitChip v-if="g.pr || g.issue || g.tag || g.sha" :git="g" /><span class="mail-grow" />
    <button v-if="g.url" class="toolbar-btn small" :class="{ 'icon-only': path }" :title="`${i18n.mail.openInBrowser}: ${g.url}`" :aria-label="i18n.mail.openInBrowser" @click="browse"><MailIcon name="external" /><template v-if="!path">{{ i18n.mail.openInBrowser }}</template></button>
    <button v-if="path" class="btn btn-secondary small" :title="`${path} (G)`" @click="$emit('repo')"><MailIcon name="branch" />{{ i18n.mail.openInRepo }}</button>
  </div>
</template>
