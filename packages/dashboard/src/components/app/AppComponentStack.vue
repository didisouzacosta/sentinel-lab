<script setup lang="ts">
import { computed } from 'vue';
import { UiCard } from '../ui';

const props = defineProps<{
	/** React's component stack as sent (`contexts.react.componentStack`): one `at Component (…)` per line. */
	stack: string;
	/** React version, shown in the card header. */
	version?: string | null;
}>();

/** One component per line, as React prints it, without the leading indentation. */
const lines = computed(() =>
	props.stack
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean),
);
</script>

<template>
	<UiCard title="Component Stack" :meta="version ? `React ${version}` : undefined">
		<!-- Focusable scroll region: long URLs scroll sideways, keyboard users included -->
		<div class="max-h-96 overflow-auto" tabindex="0" role="region" aria-label="Component stack">
			<ol class="w-max min-w-full px-4 py-3 font-mono text-body-s leading-5 text-fg">
				<li v-for="(line, index) in lines" :key="index">{{ line }}</li>
			</ol>
		</div>
	</UiCard>
</template>
