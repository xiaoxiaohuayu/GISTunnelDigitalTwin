<script setup lang="ts">
import { computed } from 'vue'
import type {
  RoamingScope,
  RoamingStateSnapshot,
  RoamingViewHeightMode,
} from '../engine/studioRoamingController'
import StudioIcon from './StudioIcon.vue'

const props = defineProps<{
  state: RoamingStateSnapshot
}>()

const emit = defineEmits<{
  togglePlay: []
  stop: []
  setSpeed: [speedKmh: number]
  setProgress: [ratio: number]
  setBore: [boreId: string]
  setScope: [scope: RoamingScope]
  setReversed: [reversed: boolean]
  setViewHeightMode: [mode: RoamingViewHeightMode]
  setLoop: [loop: boolean]
}>()

const speedOptions = [40, 60, 80, 120, 180] as const

const progressPercent = computed(() => Math.round(props.state.progress * 1000) / 10)

function handleRangeInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) {
    emit('setProgress', Math.max(0, Math.min(1, value / 1000)))
  }
}
</script>

<template>
  <section
    aria-label="隧道漫游控制面板"
    class="w-[620px] max-w-[calc(100vw-24px)] px-3.5 py-2.5 rounded-[12px] bg-[#0e1420]/94 backdrop-blur-md border border-solid border-[#38e8c6]/45 shadow-2xl space-y-2 text-[var(--ide-text)]"
  >
    <!-- 顶行：状态指示 + 当前位置 + 桩号 + 退出 -->
    <div class="flex items-center justify-between gap-2 text-[12px]">
      <div class="flex items-center gap-2 min-w-0">
        <span
          class="w-2 h-2 rounded-full shrink-0"
          :class="state.playing ? 'bg-[#38e8c6] shadow-[0_0_8px_#38e8c6]' : 'bg-[#f0b15b]'"
          aria-hidden="true"
        />
        <span class="font-600 text-white truncate">{{ state.segmentName }}</span>
        <span
          class="px-1.5 py-0.5 rounded text-[10.5px] font-600 tabular shrink-0"
          :class="
            state.insideTunnel
              ? 'bg-[#0f3a2c] text-[#8ef7e0] border border-solid border-[#38e8c6]/35'
              : 'bg-[#192842] text-[#9cc8ff] border border-solid border-[#4ea8ff]/35'
          "
        >
          {{ state.chainageLabel }}
        </span>
        <span class="text-[11px] text-[var(--ide-text-muted)] tabular hidden sm:inline shrink-0">
          {{ state.playing ? '自动巡航中' : '已暂停（可右键环视）' }}
        </span>
      </div>

      <button
        type="button"
        class="px-2 py-0.5 rounded-[6px] border border-solid border-white/15 bg-white/6 hover:bg-[#e5484d]/25 hover:border-[#f06e64]/60 text-[11px] text-[var(--ide-text-secondary)] hover:text-[#ffc4be] cursor-pointer transition flex items-center gap-1 shrink-0"
        title="退出漫游模式（快捷键 Esc）"
        @click="emit('stop')"
      >
        <StudioIcon name="x" :size="12" />
        <span>退出漫游</span>
      </button>
    </div>

    <!-- 中行：播放/暂停 + 进度滑块 + 里程读数 -->
    <div class="flex items-center gap-2.5">
      <button
        type="button"
        class="px-2.5 py-1.5 rounded-[7px] border border-solid text-[11.5px] font-600 cursor-pointer transition flex items-center gap-1.5 shrink-0"
        :class="
          state.playing
            ? 'border-[#f0b15b]/60 bg-[#3a2a12] hover:bg-[#4e3817] text-[#fbd49d]'
            : 'border-[#38e8c6]/65 bg-[#0f3a2c] hover:bg-[#14523e] text-[#8ef7e0]'
        "
        :title="state.playing ? '暂停漫游（快捷键 Space）' : '继续漫游（快捷键 Space）'"
        @click="emit('togglePlay')"
      >
        <StudioIcon :name="state.playing ? 'pause' : 'play'" :size="13" />
        <span>{{ state.playing ? '暂停' : '继续' }}</span>
      </button>

      <input
        type="range"
        min="0"
        max="1000"
        :value="Math.round(state.progress * 1000)"
        aria-label="漫游进度"
        class="flex-1 min-w-0 h-1.5 accent-[#38e8c6] cursor-pointer"
        @input="handleRangeInput"
      />

      <span class="text-[11px] text-[var(--ide-text-secondary)] tabular shrink-0 min-w-[110px] text-right">
        {{ state.distanceMeters }} / {{ state.totalMeters }} m ({{ progressPercent }}%)
      </span>
    </div>

    <!-- 底行：速度档位 + 洞筒切换 + 范围切换 + 方向/高度/循环 -->
    <div class="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[11px]">
      <!-- 速度档位 -->
      <div class="flex items-center gap-1">
        <span class="text-[var(--ide-text-muted)] mr-0.5">速度</span>
        <button
          v-for="spd in speedOptions"
          :key="spd"
          type="button"
          class="px-1.5 py-0.5 rounded-[5px] border border-solid tabular cursor-pointer transition"
          :class="
            state.speedKmh === spd
              ? 'border-[#4ea8ff]/70 bg-[#2b74ff]/28 text-white font-600'
              : 'border-white/10 bg-white/4 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
          "
          @click="emit('setSpeed', spd)"
        >
          {{ spd }}
        </button>
        <span class="text-[10px] text-[var(--ide-text-muted)]">km/h</span>
      </div>

      <!-- 洞筒 / 范围 / 视角 / 方向 / 循环 -->
      <div class="flex flex-wrap items-center gap-1">
        <template v-if="state.bores.length > 1">
          <button
            v-for="bore in state.bores"
            :key="bore.id"
            type="button"
            class="px-1.5 py-0.5 rounded-[5px] border border-solid cursor-pointer transition"
            :class="
              state.boreId === bore.id
                ? 'border-[#38e8c6]/65 bg-[#0f3a2c] text-[#8ef7e0] font-600'
                : 'border-white/10 bg-white/4 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
            "
            @click="emit('setBore', bore.id)"
          >
            {{ bore.name }}
          </button>
        </template>

        <button
          v-if="state.hasGroup"
          type="button"
          class="px-1.5 py-0.5 rounded-[5px] border border-solid cursor-pointer transition"
          :class="
            state.scope === 'group'
              ? 'border-[#4ea8ff]/65 bg-[#2b74ff]/25 text-[#b8d7ff] font-600'
              : 'border-white/10 bg-white/4 text-[var(--ide-text-secondary)] hover:bg-white/10 hover:text-white'
          "
          title="切换单座隧道漫游或整条隧道群连续穿行"
          @click="emit('setScope', state.scope === 'group' ? 'tunnel' : 'group')"
        >
          {{ state.scope === 'group' ? '全群贯通' : '当前隧道' }}
        </button>

        <button
          type="button"
          class="px-1.5 py-0.5 rounded-[5px] border border-solid border-white/12 bg-white/5 hover:bg-white/12 text-[var(--ide-text-secondary)] hover:text-white cursor-pointer transition"
          title="切换第一人称驾驶高度（2.15m）或高空巡检高度（3.8m）"
          @click="emit('setViewHeightMode', state.viewHeightMode === 'driver' ? 'inspect' : 'driver')"
        >
          {{ state.viewHeightMode === 'driver' ? '驾驶视角' : '巡检视角' }}
        </button>

        <button
          type="button"
          class="px-1.5 py-0.5 rounded-[5px] border border-solid border-white/12 bg-white/5 hover:bg-white/12 text-[var(--ide-text-secondary)] hover:text-white cursor-pointer transition"
          title="掉头反向漫游"
          @click="emit('setReversed', !state.reversed)"
        >
          反向
        </button>

        <button
          type="button"
          class="px-1.5 py-0.5 rounded-[5px] border border-solid cursor-pointer transition"
          :class="
            state.loop
              ? 'border-[#38e8c6]/50 bg-[#0f3a2c]/70 text-[#8ef7e0]'
              : 'border-white/10 bg-white/4 text-[var(--ide-text-muted)] hover:text-white'
          "
          title="开启或关闭终点自动循环漫游"
          @click="emit('setLoop', !state.loop)"
        >
          循环{{ state.loop ? '开' : '关' }}
        </button>
      </div>
    </div>
  </section>
</template>
