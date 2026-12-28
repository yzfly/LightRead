<script setup lang="ts">
import { computed, provide } from 'vue'
import { routeLocationKey, type RouteLocationNormalizedLoaded } from 'vue-router'

// Each pane needs its own book id and query even when the other pane has focus.
const props = defineProps<{ route: RouteLocationNormalizedLoaded; width: number }>()
provide(routeLocationKey, props.route)
provide('readerPaneWidth', computed(() => props.width))
</script>

<template>
  <router-view :route="route" />
</template>
