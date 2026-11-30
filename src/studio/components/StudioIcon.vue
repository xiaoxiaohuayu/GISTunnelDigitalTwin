<script lang="ts">
export type { StudioIconName } from './studioIcons'
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { STUDIO_ICONS, type StudioIconName } from './studioIcons'

/**
 * 统一图标出口：名称 → Iconify 图标组件。
 * 全部图标在构建期编译为内联 SVG，运行时不发起网络请求。
 */
const props = withDefaults(
  defineProps<{
    name: StudioIconName
    size?: number
  }>(),
  {
    size: 14,
  },
)

const glyph = computed(() => STUDIO_ICONS[props.name] ?? STUDIO_ICONS.cube)
</script>

<template>
  <component
    :is="glyph"
    class="studio-glyph"
    :style="{ fontSize: `${size}px` }"
    aria-hidden="true"
    focusable="false"
  />
</template>
