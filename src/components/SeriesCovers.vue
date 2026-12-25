<script setup lang="ts">
import { computed, ref } from 'vue'
import { shortTitle } from '../services/displayTitle'
import { useLibrary } from '../stores/library'

/** 合集封面: 前三册立成一叠, 第一册在最前; 没有封面的书用合集配色画书名 */
const props = defineProps<{ books: { id: string; title: string }[] }>()
const library = useLibrary()
const broken = ref(new Set<string>())
const shown = computed(() => props.books.slice(0, 3).map(book => {
  const url = library.coverUrls[book.id]
  const title = shortTitle(book.title)
  const upright = /\p{Script=Han}/u.test(title)
  return { id: book.id, title: upright ? title.replace(/\s+/g, '') : title, upright, url: url && !broken.value.has(url) ? url : '' }
}))
</script>

<template>
  <span class="covers" :data-count="shown.length" aria-hidden="true">
    <span v-for="book in shown" :key="book.id" class="volume">
      <img v-if="book.url" :src="book.url" alt="" loading="lazy" decoding="async" @error="broken.add(book.url)" />
      <b v-else :class="{ upright: book.upright }"><span>{{ book.title }}</span></b>
    </span>
    <span v-if="!shown.length" class="volume blank">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 7v10M7 12h10" /></svg>
    </span>
  </span>
</template>

<style scoped>
.covers { display: block; position: relative; width: 100%; height: 100%; }
.volume {
  position: absolute; bottom: 0; left: 50%; z-index: 3; height: 100%; aspect-ratio: 2 / 3; overflow: hidden;
  transform: translateX(-50%); transform-origin: 50% 100%;
  border-radius: var(--radius-xs); background: var(--tone-ink); color: var(--tone-ink); container-type: size; box-shadow: var(--cover-shadow);
}
.volume::after { content: ''; position: absolute; inset: 0; border: 1px solid var(--cover-edge); border-radius: inherit; }
.volume:nth-child(2) { z-index: 2; height: 88%; transform: translateX(8%) rotate(5deg); }
.volume:nth-child(3) { z-index: 1; height: 88%; transform: translateX(-108%) rotate(-5deg); }
[data-count='2'] .volume:nth-child(1) { transform: translateX(-74%); }
[data-count='2'] .volume:nth-child(2) { transform: translateX(-10%) rotate(5deg); }
.volume img { display: block; width: 100%; height: 100%; object-fit: cover; filter: saturate(.92); }
.volume b {
  /* 布面精装: 书名写在贴签上; 小得写不下字时只留贴签 */
  position: absolute; top: 9%; left: 12%; box-sizing: border-box; min-width: 30%; max-width: 76%; height: 68%; padding: 6px 3px; overflow: hidden;
  background: var(--tone-wash); writing-mode: vertical-rl; text-align: center;
  font-family: 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif; font-size: var(--fs-caption); font-weight: var(--fw-medium); line-height: 1.25;
}
.upright { text-orientation: upright; }
@container (max-height: 70px) { .volume b { padding: 0; } .volume b span { display: none; } }
.blank { display: grid; place-items: center; background: none; color: inherit; border: 1.5px dashed currentColor; box-shadow: none; opacity: .5; }
.blank::after { display: none; }
.blank svg { width: 40%; }
</style>
