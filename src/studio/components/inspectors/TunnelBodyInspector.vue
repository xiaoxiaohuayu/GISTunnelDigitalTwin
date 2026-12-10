<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  CenterlineControlPoint,
  GeoPoint,
  PortalFacadeTexture,
  PortalTitleMode,
  TunnelBodyConfig,
  TunnelBoreConfig,
  TunnelWallConfig,
  VerticalProfileMode,
} from '../../schema/tunnelSchema'
import {
  PORTAL_FACADE_TEXTURE_OPTIONS,
  PORTAL_TITLE_IMAGE_PRESETS,
} from '../../schema/defaultScene'
import { resolvePortalImageUrl } from '../../engine/studioPortalSite'
import StudioIcon from '../StudioIcon.vue'
import {
  computeEndPointFromVector,
  computeTunnelAlignmentMetrics,
  formatChainage,
  getBoreDirectionLabel,
  parseChainage,
  type TunnelAlignmentMetrics,
} from '../../geometry/alignmentMath'
import {
  createMidpointControlPoint,
  flattenControlPointElevations,
  parseCenterlinePointsText,
  type CenterlinePresetKind,
} from '../../geometry/centerlineMath'
import type { CenterlinePointKey } from '../../engine/studioCenterlineEditor'

const props = defineProps<{
  tunnel: TunnelBodyConfig
  wall: TunnelWallConfig
  alignment: TunnelAlignmentMetrics
  centerlineEditVisible?: boolean
  selectedControlPointKey?: CenterlinePointKey | null
}>()

const emit = defineEmits<{
  applyTunnel: [nextTunnel: TunnelBodyConfig]
  updateWall: [patch: Partial<TunnelWallConfig>]
  swapDirections: []
  applyPreset: [preset: CenterlinePresetKind]
  toggleCenterlineEdit: []
  focusControlPoint: [key: CenterlinePointKey, point: GeoPoint]
  importCenterline: [points: GeoPoint[]]
}>()

function cloneTunnel(src: TunnelBodyConfig): TunnelBodyConfig {
  return JSON.parse(JSON.stringify(src)) as TunnelBodyConfig
}

const draftTunnel = ref<TunnelBodyConfig>(cloneTunnel(props.tunnel))
const boreChainageInputs = ref<Record<string, string>>({})
const boreChainageErrors = ref<Record<string, string>>({})
const showBatchImport = ref(false)
const batchImportText = ref('')
const batchImportError = ref('')

function syncDraftFromProps(src: TunnelBodyConfig): void {
  const cloned = cloneTunnel(src)
  if (!Array.isArray(cloned.controlPoints)) {
    cloned.controlPoints = []
  }
  draftTunnel.value = cloned
  const nextInputs: Record<string, string> = {}
  for (const b of src.bores) {
    nextInputs[b.id] = formatChainage(b.startChainage)
  }
  boreChainageInputs.value = nextInputs
  boreChainageErrors.value = {}
}

watch(
  () => props.tunnel,
  next => {
    syncDraftFromProps(next)
  },
  { deep: true, immediate: true },
)

const draftAlignment = computed(() => computeTunnelAlignmentMetrics(draftTunnel.value))

const draftVerticalMode = computed<VerticalProfileMode>(
  () => draftTunnel.value.verticalProfileMode ?? 'linear',
)

const draftControlPoints = computed(() => {
  const list = draftTunnel.value.controlPoints ?? []
  if (draftVerticalMode.value === 'linear' && list.length > 0) {
    return flattenControlPointElevations(
      draftTunnel.value.startPoint,
      draftTunnel.value.endPoint,
      list,
    )
  }
  return list
})

const minRadiusWarning = computed(() => {
  const r = draftAlignment.value.minCurveRadius
  if (!Number.isFinite(r)) return ''
  const maxOff = draftTunnel.value.bores.reduce((acc, b) => Math.max(acc, Math.abs(b.lateralOffset)), 12)
  const safeMin = Math.max(80, maxOff * 3.5)
  if (r < safeMin) return `急弯风险：当前最小半径 ${r} m < ${Math.round(safeMin)} m，建议拉缓控制点`
  if (r < 250) return `注意：最小弯曲半径 ${r} m，小于常规 80km/h 公路隧道建议值（250 m）`
  return ''
})

const gradeWarning = computed(() => {
  const maxG = Math.abs(draftAlignment.value.maxAbsGradePercent)
  if (maxG > 4) {
    return `纵坡过陡风险：当前最大纵坡 ${maxG.toFixed(2)}% > 4%（真实公路隧道一般控制在 ±3% 以内），建议调整起止高程或使用隧道群「顺平纵坡」`
  }
  if (maxG > 3) {
    return `注意：当前最大纵坡 ${maxG.toFixed(2)}%，高于常规公路隧道建议限值（3%）`
  }
  return ''
})

function setDraftVerticalMode(mode: VerticalProfileMode): void {
  const list = draftTunnel.value.controlPoints ?? []
  draftTunnel.value = {
    ...draftTunnel.value,
    verticalProfileMode: mode,
    controlPoints:
      mode === 'linear' && list.length > 0
        ? flattenControlPointElevations(
            draftTunnel.value.startPoint,
            draftTunnel.value.endPoint,
            list,
          )
        : list,
  }
}

function updateDraftControlPoint(id: string, patch: Partial<CenterlineControlPoint>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    controlPoints: (draftTunnel.value.controlPoints ?? []).map(cp =>
      cp.id === id ? { ...cp, ...patch } : cp,
    ),
  }
}

function addDraftControlPoint(): void {
  const list = draftTunnel.value.controlPoints ?? []
  const lastBeforeEnd = list.length > 0 ? list[list.length - 1]! : draftTunnel.value.startPoint
  const created = createMidpointControlPoint(
    lastBeforeEnd,
    draftTunnel.value.endPoint,
    list.length + 1,
    list.length % 2 === 0 ? 32 : -32,
  )
  draftTunnel.value = {
    ...draftTunnel.value,
    controlPoints: [...list, created],
  }
}

function removeDraftControlPoint(id: string): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    controlPoints: (draftTunnel.value.controlPoints ?? []).filter(cp => cp.id !== id),
  }
}

function moveDraftControlPointOrder(index: number, delta: -1 | 1): void {
  const list = [...(draftTunnel.value.controlPoints ?? [])]
  const nextIndex = index + delta
  if (nextIndex < 0 || nextIndex >= list.length) return
  const [moved] = list.splice(index, 1)
  list.splice(nextIndex, 0, moved!)
  draftTunnel.value = {
    ...draftTunnel.value,
    controlPoints: list,
  }
}

function handleBatchImport(): void {
  batchImportError.value = ''
  const points = parseCenterlinePointsText(
    batchImportText.value,
    draftTunnel.value.startPoint.elevation,
  )
  if (points.length < 2) {
    batchImportError.value = '至少需要 2 行有效坐标（格式：经度,纬度,高程，如 103.560000,30.910000,700）'
    return
  }
  emit('importCenterline', points)
  batchImportText.value = ''
  showBatchImport.value = false
}

const hasChainageErrors = computed(() => Object.keys(boreChainageErrors.value).length > 0)

const hasPendingChanges = computed(
  () => JSON.stringify(draftTunnel.value) !== JSON.stringify(props.tunnel),
)

function updateDraftBody(patch: Partial<TunnelBodyConfig>): void {
  draftTunnel.value = { ...draftTunnel.value, ...patch }
}

function updateDraftArch(patch: Partial<TunnelBodyConfig['portalArch']>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    portalArch: { ...draftTunnel.value.portalArch, ...patch },
  }
}

function updateDraftBore(boreId: string, patch: Partial<TunnelBoreConfig>): void {
  draftTunnel.value = {
    ...draftTunnel.value,
    bores: draftTunnel.value.bores.map(b => (b.id === boreId ? { ...b, ...patch } : b)),
  }
}

function updateDraftPoint(which: 'startPoint' | 'endPoint', patch: Partial<TunnelBodyConfig['startPoint']>): void {
  const nextTunnel: TunnelBodyConfig = {
    ...draftTunnel.value,
    [which]: { ...draftTunnel.value[which], ...patch },
  }
  if ((nextTunnel.verticalProfileMode ?? 'linear') === 'linear' && nextTunnel.controlPoints?.length) {
    nextTunnel.controlPoints = flattenControlPointElevations(
      nextTunnel.startPoint,
      nextTunnel.endPoint,
      nextTunnel.controlPoints,
    )
  }
  draftTunnel.value = nextTunnel
}

function applyDraftVector(next: { horizontalLength?: number; headingDeg?: number; gradePercent?: number }): void {
  const current = draftAlignment.value
  const nextEnd = computeEndPointFromVector(
    draftTunnel.value.startPoint,
    next.horizontalLength ?? current.horizontalLength,
    next.headingDeg ?? current.headingDeg,
    next.gradePercent ?? current.gradePercent,
  )
  updateDraftPoint('endPoint', nextEnd)
}

function commitBoreChainage(boreId: string): boolean {
  const raw = boreChainageInputs.value[boreId] ?? ''
  const parsed = parseChainage(raw)
  if (parsed === null || parsed < 0 || parsed > 500000) {
    boreChainageErrors.value = {
      ...boreChainageErrors.value,
      [boreId]: '格式无效，请输入如 K10+000 或米数 10000',
    }
    return false
  }
  const { [boreId]: _removed, ...restErrors } = boreChainageErrors.value
  boreChainageErrors.value = restErrors
  const rounded = Math.round(parsed * 10) / 10
  updateDraftBore(boreId, { startChainage: rounded })
  boreChainageInputs.value = { ...boreChainageInputs.value, [boreId]: formatChainage(rounded) }
  return true
}

function handleApply(): void {
  let allValid = true
  for (const bore of draftTunnel.value.bores) {
    if (!commitBoreChainage(bore.id)) {
      allValid = false
    }
  }
  if (!allValid || hasChainageErrors.value) return
  emit('applyTunnel', cloneTunnel(draftTunnel.value))
}

function handleResetDraft(): void {
  syncDraftFromProps(props.tunnel)
}

function asNum(value: unknown, cb: (num: number) => void): void {
  if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
    cb(Number(value))
  }
}

const portalImageError = ref('')

const draftTitleMode = computed<PortalTitleMode>(() => draftTunnel.value.portalArch.titleMode ?? 'text')
const draftFacadeTexture = computed<PortalFacadeTexture>(
  () => draftTunnel.value.portalArch.facadeTexture ?? 'default',
)

/** 将用户上传的本地门头图片缩放压缩为 Data URL，避免体积过大超出本地存储限制 */
function readCompressedPortalImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('请选择 PNG、JPG 或 WebP 格式的图片文件'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : ''
      if (!rawUrl) {
        reject(new Error('图片内容为空'))
        return
      }
      const img = new Image()
      img.onerror = () => reject(new Error('图片解析失败，请更换有效图片'))
      img.onload = () => {
        const maxWidth = 1400
        const scale = img.width > maxWidth ? maxWidth / img.width : 1
        const width = Math.max(1, Math.round(img.width * scale))
        const height = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(rawUrl)
          return
        }
        ctx.drawImage(img, 0, 0, width, height)
        const preserveAlpha = file.type === 'image/png' || file.type === 'image/webp'
        resolve(preserveAlpha ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.88))
      }
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

async function handlePortalImageUpload(
  event: Event,
  target: { scope: 'shared' } | { scope: 'bore'; boreId: string; end: 'start' | 'end' },
): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  portalImageError.value = ''
  try {
    const dataUrl = await readCompressedPortalImage(file)
    if (target.scope === 'shared') {
      updateDraftArch({ titleMode: 'image', titleImageUrl: dataUrl })
    } else if (target.end === 'start') {
      updateDraftBore(target.boreId, { startPortalImageUrl: dataUrl })
      if (draftTitleMode.value !== 'image') updateDraftArch({ titleMode: 'image' })
    } else {
      updateDraftBore(target.boreId, { endPortalImageUrl: dataUrl })
      if (draftTitleMode.value !== 'image') updateDraftArch({ titleMode: 'image' })
    }
  } catch (err) {
    portalImageError.value = err instanceof Error ? err.message : '图片处理失败'
  } finally {
    input.value = ''
  }
}

function applyPortalTitlePreset(preset: (typeof PORTAL_TITLE_IMAGE_PRESETS)[number]): void {
  portalImageError.value = ''
  updateDraftArch({
    titleMode: 'image',
    titleImageUrl: preset.url,
    titleImageWidth: preset.width,
    titleImageHeight: preset.height,
  })
}
</script>

<template>
  <div class="space-y-4 pb-2">
    <!-- 隧道名称与编号 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="info" :size="13" />
        <h3 class="twin-section-title">隧道基础信息</h3>
      </div>
      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">隧道主名称（各洞口默认题字）</label>
        <el-input
          size="small"
          :model-value="draftTunnel.name"
          placeholder="例如：青山隧道"
          @update:model-value="(value: unknown) => updateDraftBody({ name: String(value ?? '') })"
        />
      </div>
      <div class="space-y-1">
        <label class="text-[12px] text-twin-muted block">工程编号</label>
        <el-input
          size="small"
          :model-value="draftTunnel.code"
          placeholder="例如：G42-QS-01"
          @update:model-value="(value: unknown) => updateDraftBody({ code: String(value ?? '') })"
        />
      </div>
    </section>

    <!-- 隧道墙体与衬砌（实时生效） -->
    <section class="twin-card p-3 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="wall" :size="13" />
          <h3 class="twin-section-title">隧道墙体与衬砌</h3>
        </div>
        <el-switch
          size="small"
          :model-value="props.wall.visible"
          active-text="显示墙体"
          @update:model-value="(value: unknown) => emit('updateWall', { visible: Boolean(value) })"
        />
      </div>

      <div class="space-y-1">
        <div class="flex items-center justify-between text-[12px] text-twin-muted">
          <span>墙体不透明度（半透明透视内部）</span>
          <span class="tabular">{{ Math.round(props.wall.opacity * 100) }}%</span>
        </div>
        <el-slider
          size="small"
          :min="0.15"
          :max="1"
          :step="0.05"
          :model-value="props.wall.opacity"
          @update:model-value="(value: unknown) => asNum(value, opacity => emit('updateWall', { opacity }))"
        />
      </div>
    </section>

    <!-- 各洞口门头题字与写实贴图 -->
    <section class="twin-card p-3 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="portal-sign" :size="13" />
          <h3 class="twin-section-title">洞口门头与贴图</h3>
        </div>
        <div class="flex items-center gap-2">
          <button
            v-if="draftTunnel.bores.length >= 2"
            type="button"
            class="px-2 py-1 rounded-[6px] border border-solid border-atlas-warn/45 bg-atlas-warn/14 hover:bg-atlas-warn/25 text-atlas-warn text-[11px] font-600 cursor-pointer transition-colors flex items-center gap-1"
            title="一键互换双洞上下行行车方向"
            @click="emit('swapDirections')"
          >
            <StudioIcon name="swap" :size="11" />
            <span>互换上下行</span>
          </button>
          <div v-if="draftTitleMode === 'text'" class="flex items-center gap-1">
            <span class="text-[11px] text-twin-muted">字色</span>
            <el-color-picker
              size="small"
              :model-value="draftTunnel.portalArch.textColor"
              @update:model-value="(value: unknown) => value && updateDraftArch({ textColor: String(value) })"
            />
          </div>
        </div>
      </div>

      <!-- 洞门端墙写实纹理选择 -->
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">洞门端墙材质贴图</label>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="opt in PORTAL_FACADE_TEXTURE_OPTIONS"
            :key="opt.value"
            type="button"
            class="px-1.5 py-1 rounded-[5px] border border-solid text-[11px] font-500 cursor-pointer transition-colors"
            :class="
              draftFacadeTexture === opt.value
                ? 'border-atlas-accent/65 bg-atlas-accent/22 text-white'
                : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10 hover:text-twin-text'
            "
            @click="updateDraftArch({ facadeTexture: opt.value })"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <!-- 门头隧道名形式：文字题字 / 图片贴图 -->
      <div class="p-2.5 rounded-[6px] bg-white/4 border border-solid border-white/10 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-600 text-twin-text">拱门上方隧道名形式</span>
          <div class="grid grid-cols-2 gap-1">
            <button
              type="button"
              class="px-2 py-0.5 rounded-[5px] border border-solid text-[11px] font-500 cursor-pointer transition-colors"
              :class="
                draftTitleMode === 'text'
                  ? 'border-atlas-accent/65 bg-atlas-accent/22 text-white'
                  : 'border-white/12 bg-white/4 text-twin-muted hover:text-white'
              "
              @click="updateDraftArch({ titleMode: 'text' })"
            >
              文字题字
            </button>
            <button
              type="button"
              class="px-2 py-0.5 rounded-[5px] border border-solid text-[11px] font-500 cursor-pointer transition-colors"
              :class="
                draftTitleMode === 'image'
                  ? 'border-atlas-ok/65 bg-atlas-ok/20 text-atlas-ok'
                  : 'border-white/12 bg-white/4 text-twin-muted hover:text-white'
              "
              @click="updateDraftArch({ titleMode: 'image' })"
            >
              图片贴图
            </button>
          </div>
        </div>

        <template v-if="draftTitleMode === 'image'">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="preset in PORTAL_TITLE_IMAGE_PRESETS"
              :key="preset.id"
              type="button"
              class="px-2 py-1 rounded-[5px] border border-solid text-[11px] cursor-pointer transition-colors"
              :class="
                draftTunnel.portalArch.titleImageUrl === preset.url
                  ? 'border-atlas-ok/60 bg-atlas-ok/16 text-atlas-ok font-600'
                  : 'border-white/15 bg-white/6 hover:bg-white/12 text-twin-text'
              "
              @click="applyPortalTitlePreset(preset)"
            >
              {{ preset.label }}
            </button>
            <label
              class="px-2 py-1 rounded-[5px] border border-solid border-atlas-accent/45 bg-atlas-accent/14 hover:bg-atlas-accent/24 text-[11px] text-atlas-accent font-500 cursor-pointer transition-colors"
            >
              上传本地图片
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                class="sr-only"
                @change="handlePortalImageUpload($event, { scope: 'shared' })"
              />
            </label>
            <button
              v-if="draftTunnel.portalArch.titleImageUrl"
              type="button"
              class="px-2 py-1 rounded-[5px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-danger/20 text-[11px] text-twin-muted hover:text-[#ff9f9c] cursor-pointer"
              @click="updateDraftArch({ titleImageUrl: '' })"
            >
              清空
            </button>
          </div>

          <div
            v-if="draftTunnel.portalArch.titleImageUrl"
            class="rounded-[5px] overflow-hidden border border-solid border-white/15 bg-black/35 p-1"
          >
            <img
              :src="resolvePortalImageUrl(draftTunnel.portalArch.titleImageUrl)"
              alt="洞口门头贴图预览"
              class="w-full max-h-[68px] object-contain block"
            />
          </div>
          <div v-else class="text-[11px] text-twin-muted">
            尚未选择统一门头图片（未配置时自动回退为文字题字）。支持透明底 PNG 书法字或石碑整图。
          </div>

          <div class="grid grid-cols-2 gap-2 pt-0.5">
            <div class="space-y-0.5">
              <div class="flex items-center justify-between text-[11px] text-twin-muted">
                <span>牌面宽度</span>
                <span class="tabular">{{ (draftTunnel.portalArch.titleImageWidth ?? 5.4).toFixed(1) }} m</span>
              </div>
              <el-slider
                size="small"
                :min="3"
                :max="9"
                :step="0.2"
                :model-value="draftTunnel.portalArch.titleImageWidth ?? 5.4"
                @update:model-value="(value: unknown) => asNum(value, titleImageWidth => updateDraftArch({ titleImageWidth }))"
              />
            </div>
            <div class="space-y-0.5">
              <div class="flex items-center justify-between text-[11px] text-twin-muted">
                <span>牌面高度</span>
                <span class="tabular">{{ (draftTunnel.portalArch.titleImageHeight ?? 1.05).toFixed(2) }} m</span>
              </div>
              <el-slider
                size="small"
                :min="0.5"
                :max="2.2"
                :step="0.05"
                :model-value="draftTunnel.portalArch.titleImageHeight ?? 1.05"
                @update:model-value="(value: unknown) => asNum(value, titleImageHeight => updateDraftArch({ titleImageHeight }))"
              />
            </div>
          </div>
          <div v-if="portalImageError" class="text-[11px] text-atlas-danger">
            {{ portalImageError }}
          </div>
        </template>
      </div>

      <div
        v-for="bore in draftTunnel.bores"
        :key="bore.id"
        class="p-2.5 rounded-[6px] bg-white/4 border border-solid border-white/10 space-y-2"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-600 text-twin-accent">{{ bore.name }}</span>
          <span class="px-1.5 py-0.5 rounded bg-white/8 text-[11px] text-twin-muted">
            {{ getBoreDirectionLabel(bore.direction) }} · {{ bore.laneCount }}车道
          </span>
        </div>
        <template v-if="draftTitleMode === 'text'">
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">起点洞口文字（留空跟随主名称）</label>
            <el-input
              size="small"
              :model-value="bore.startPortalName ?? ''"
              :placeholder="draftTunnel.name || '青山隧道'"
              @update:model-value="(value: unknown) => updateDraftBore(bore.id, { startPortalName: String(value ?? '') })"
            />
          </div>
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">终点洞口文字（留空跟随主名称）</label>
            <el-input
              size="small"
              :model-value="bore.endPortalName ?? ''"
              :placeholder="draftTunnel.name || '青山隧道'"
              @update:model-value="(value: unknown) => updateDraftBore(bore.id, { endPortalName: String(value ?? '') })"
            />
          </div>
        </template>
        <div v-else class="grid grid-cols-2 gap-1.5">
          <div class="space-y-1">
            <span class="text-[11px] text-twin-muted block">起点独立图片</span>
            <div class="flex items-center gap-1">
              <label
                class="flex-1 text-center px-1.5 py-1 rounded-[5px] border border-solid border-white/15 bg-white/6 hover:bg-white/12 text-[11px] text-twin-text cursor-pointer truncate"
              >
                {{ bore.startPortalImageUrl ? '已设独立图' : '沿用主贴图' }}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  class="sr-only"
                  @change="handlePortalImageUpload($event, { scope: 'bore', boreId: bore.id, end: 'start' })"
                />
              </label>
              <button
                v-if="bore.startPortalImageUrl"
                type="button"
                class="px-1.5 py-1 rounded-[5px] border-0 bg-white/8 hover:bg-atlas-danger/25 text-[11px] text-twin-muted hover:text-[#ff9f9c] cursor-pointer"
                title="清除独立图片"
                @click="updateDraftBore(bore.id, { startPortalImageUrl: '' })"
              >
                ×
              </button>
            </div>
          </div>
          <div class="space-y-1">
            <span class="text-[11px] text-twin-muted block">终点独立图片</span>
            <div class="flex items-center gap-1">
              <label
                class="flex-1 text-center px-1.5 py-1 rounded-[5px] border border-solid border-white/15 bg-white/6 hover:bg-white/12 text-[11px] text-twin-text cursor-pointer truncate"
              >
                {{ bore.endPortalImageUrl ? '已设独立图' : '沿用主贴图' }}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  class="sr-only"
                  @change="handlePortalImageUpload($event, { scope: 'bore', boreId: bore.id, end: 'end' })"
                />
              </label>
              <button
                v-if="bore.endPortalImageUrl"
                type="button"
                class="px-1.5 py-1 rounded-[5px] border-0 bg-white/8 hover:bg-atlas-danger/25 text-[11px] text-twin-muted hover:text-[#ff9f9c] cursor-pointer"
                title="清除独立图片"
                @click="updateDraftBore(bore.id, { endPortalImageUrl: '' })"
              >
                ×
              </button>
            </div>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2 pt-0.5">
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">起始桩号（如 K10+000）</label>
            <el-input
              size="small"
              v-model="boreChainageInputs[bore.id]"
              placeholder="K10+000 或 10000"
              @blur="commitBoreChainage(bore.id)"
              @keyup.enter="commitBoreChainage(bore.id)"
            />
          </div>
          <div class="space-y-1">
            <label class="text-[11px] text-twin-muted block">结束桩号（自动）</label>
            <el-input
              size="small"
              :model-value="formatChainage(bore.startChainage + draftAlignment.horizontalLength)"
              disabled
            />
          </div>
        </div>
        <div v-if="boreChainageErrors[bore.id]" class="text-[11px] text-atlas-danger">
          {{ boreChainageErrors[bore.id] }}
        </div>
      </div>
    </section>

    <!-- 弯曲中线与控制点 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="studio-section-head studio-section-head--inline">
          <StudioIcon name="ruler" :size="13" />
          <h3 class="twin-section-title">弯曲中线与控制点</h3>
        </div>
        <span
          class="px-1.5 py-0.5 rounded text-[11px] font-600 shrink-0"
          :class="
            draftAlignment.isCurved
              ? 'bg-atlas-ok/12 text-atlas-ok'
              : 'bg-white/8 text-twin-muted'
          "
        >
          {{ draftAlignment.isCurved ? `弯曲 · ${draftControlPoints.length} 点` : '直线中线' }}
        </span>
      </div>

      <!-- 一键弯道预设 + 3D 视口控制点交互编辑 -->
      <div class="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid text-[11px] font-500 cursor-pointer transition-colors"
          :class="
            !draftAlignment.isCurved
              ? 'border-atlas-accent/65 bg-atlas-accent/22 text-white'
              : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10 hover:text-twin-text'
          "
          @click="emit('applyPreset', 'straight')"
        >
          直线
        </button>
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-ok/16 hover:border-atlas-ok/50 text-[11px] text-twin-text font-500 cursor-pointer transition-colors"
          @click="emit('applyPreset', 'gentle_arc')"
        >
          平缓单弯
        </button>
        <button
          type="button"
          class="px-2 py-1.5 rounded-[6px] border border-solid border-white/12 bg-white/4 hover:bg-atlas-ok/16 hover:border-atlas-ok/50 text-[11px] text-twin-text font-500 cursor-pointer transition-colors"
          @click="emit('applyPreset', 's_curve')"
        >
          S 形弯道
        </button>
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-1.5 rounded-[6px] border border-solid text-[12px] font-600 cursor-pointer transition-colors flex items-center justify-center gap-1.5"
        :class="
          props.centerlineEditVisible
            ? 'border-atlas-ok/60 bg-[#0d3540] text-atlas-ok'
            : 'border-atlas-accent/40 bg-atlas-accent/14 hover:bg-atlas-accent/24 text-atlas-accent'
        "
        @click="emit('toggleCenterlineEdit')"
      >
        <span
          class="w-1.5 h-1.5 rounded-full shrink-0"
          :class="props.centerlineEditVisible ? 'bg-atlas-ok' : 'bg-atlas-accent'"
          aria-hidden="true"
        />
        <span>{{ props.centerlineEditVisible ? '正在 3D 视口编辑弯道控制点（点击关闭）' : '在 3D 视口中直接拖拽掰弯中线' }}</span>
      </button>

      <!-- 纵断面模式（平纵分离，消除洞身随地形/中间点起伏） -->
      <div class="p-2 rounded-[7px] bg-white/4 border border-solid border-white/10 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-600 text-twin-text">纵断面高程模式</span>
          <span class="text-[10px] text-twin-muted">
            {{ draftVerticalMode === 'linear' ? '平纵分离 · 恒定纵坡' : '逐点自定义高程' }}
          </span>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            class="px-2 py-1 rounded-[5px] border border-solid text-[11px] font-500 cursor-pointer transition"
            :class="
              draftVerticalMode === 'linear'
                ? 'border-[#38e8c6]/65 bg-[#0f3a2c] text-[#8ef7e0]'
                : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10 hover:text-twin-text'
            "
            @click="setDraftVerticalMode('linear')"
          >
            恒定纵坡（推荐）
          </button>
          <button
            type="button"
            class="px-2 py-1 rounded-[5px] border border-solid text-[11px] font-500 cursor-pointer transition"
            :class="
              draftVerticalMode === 'custom'
                ? 'border-[#f59e0b]/65 bg-[#361e12] text-[#fcd38d]'
                : 'border-white/12 bg-white/4 text-twin-muted hover:bg-white/10 hover:text-twin-text'
            "
            @click="setDraftVerticalMode('custom')"
          >
            自由高程
          </button>
        </div>
        <div class="text-[10.5px] leading-snug text-twin-muted">
          {{
            draftVerticalMode === 'linear'
              ? '平面弯道与高程分离：洞身按起止高程保持恒定纵坡，不会因中间控制点或贴地数据上下起伏。'
              : '允许每个中间控制点设置独立高程（变坡/竖曲线），请控制最大纵坡在 ±3% 以内。'
          }}
        </div>
      </div>

      <div class="text-[11px] text-twin-sub tabular flex flex-wrap gap-x-2.5 gap-y-0.5">
        <span>曲线长：{{ draftAlignment.horizontalLength }} m</span>
        <span>
          最小半径：{{ Number.isFinite(draftAlignment.minCurveRadius) ? `${draftAlignment.minCurveRadius} m` : '∞（直线）' }}
        </span>
        <span>最大纵坡：{{ draftAlignment.maxAbsGradePercent }}%</span>
        <span v-if="draftAlignment.isCurved">
          方位：{{ draftAlignment.headingDeg }}° → {{ draftAlignment.endHeadingDeg }}°
        </span>
      </div>

      <div
        v-if="gradeWarning"
        class="px-2.5 py-1.5 rounded-[6px] bg-[#361e12] border border-solid border-[#f59e0b]/45 text-[11px] text-[#fcd38d]"
      >
        {{ gradeWarning }}
      </div>

      <div
        v-if="minRadiusWarning"
        class="px-2.5 py-1.5 rounded-[6px] bg-[#361e12] border border-solid border-[#f59e0b]/45 text-[11px] text-[#fcd38d]"
      >
        {{ minRadiusWarning }}
      </div>

      <!-- 中间控制点列表 -->
      <div v-if="draftControlPoints.length > 0" class="space-y-2 pt-0.5">
        <div
          v-for="(cp, idx) in draftControlPoints"
          :key="cp.id"
          class="p-2 rounded-[6px] border border-solid space-y-1.5 transition-colors"
          :class="
            props.selectedControlPointKey === cp.id
              ? 'bg-atlas-ok/12 border-atlas-ok/55'
              : 'bg-white/4 border-white/10'
          "
        >
          <div class="flex items-center justify-between gap-1.5">
            <button
              type="button"
              class="px-1.5 py-0.5 rounded bg-atlas-ok/16 hover:bg-atlas-ok/28 border-0 text-[11px] font-600 text-atlas-ok cursor-pointer"
              title="定位并选中此控制点进行 3D 拖拽"
              @click="emit('focusControlPoint', cp.id, cp)"
            >
              P{{ idx + 1 }} · {{ cp.label || '弯道控制点' }}
            </button>
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border-0 text-[11px] text-twin-muted hover:text-white cursor-pointer disabled:opacity-35"
                :disabled="idx === 0"
                title="上移"
                @click="moveDraftControlPointOrder(idx, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="px-1.5 py-0.5 rounded bg-white/6 hover:bg-white/14 border-0 text-[11px] text-twin-muted hover:text-white cursor-pointer disabled:opacity-35"
                :disabled="idx === draftControlPoints.length - 1"
                title="下移"
                @click="moveDraftControlPointOrder(idx, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="px-1.5 py-0.5 rounded bg-atlas-danger/16 hover:bg-atlas-danger/30 border-0 text-[11px] text-[#ff9f9c] cursor-pointer"
                title="删除此控制点"
                @click="removeDraftControlPoint(cp.id)"
              >
                删
              </button>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-1.5">
            <div class="space-y-0.5">
              <label class="text-[11px] text-twin-muted block">经度</label>
              <el-input-number
                size="small"
                class="w-full"
                :precision="6"
                :step="0.0002"
                :min="-180"
                :max="180"
                :controls="false"
                :model-value="cp.longitude"
                @update:model-value="(value: unknown) => asNum(value, longitude => updateDraftControlPoint(cp.id, { longitude }))"
              />
            </div>
            <div class="space-y-0.5">
              <label class="text-[11px] text-twin-muted block">纬度</label>
              <el-input-number
                size="small"
                class="w-full"
                :precision="6"
                :step="0.0002"
                :min="-85"
                :max="85"
                :controls="false"
                :model-value="cp.latitude"
                @update:model-value="(value: unknown) => asNum(value, latitude => updateDraftControlPoint(cp.id, { latitude }))"
              />
            </div>
            <div class="space-y-0.5">
              <label class="text-[11px] text-twin-muted block">
                {{ draftVerticalMode === 'linear' ? '高程(自动)' : '高程(m)' }}
              </label>
              <el-input-number
                size="small"
                class="w-full"
                :precision="2"
                :step="1"
                :min="-500"
                :max="8000"
                :controls="false"
                :disabled="draftVerticalMode === 'linear'"
                :model-value="cp.elevation"
                @update:model-value="(value: unknown) => asNum(value, elevation => updateDraftControlPoint(cp.id, { elevation }))"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          class="flex-1 px-2 py-1.5 rounded-[6px] border border-dashed border-atlas-ok/45 bg-atlas-ok/8 hover:bg-atlas-ok/16 text-atlas-ok text-[11px] font-600 cursor-pointer transition-colors"
          @click="addDraftControlPoint"
        >
          + 添加中间控制点
        </button>
        <button
          type="button"
          class="px-2.5 py-1.5 rounded-[6px] border border-solid border-white/14 bg-white/5 hover:bg-white/12 text-twin-muted hover:text-twin-text text-[11px] cursor-pointer transition-colors"
          @click="showBatchImport = !showBatchImport"
        >
          {{ showBatchImport ? '收起导入' : '导入坐标' }}
        </button>
      </div>

      <!-- 批量导入里程桩坐标 -->
      <div v-if="showBatchImport" class="p-2 rounded-[6px] bg-black/25 border border-solid border-white/10 space-y-1.5">
        <div class="text-[11px] text-twin-muted">
          粘贴里程桩坐标（每行「经度,纬度,高程」，首尾为起终点，中间自动作为弯道控制点）：
        </div>
        <el-input
          v-model="batchImportText"
          type="textarea"
          :rows="4"
          size="small"
          placeholder="103.560000,30.910000,700&#10;103.564200,30.910450,704&#10;103.568400,30.909650,708&#10;103.572550,30.910000,700"
        />
        <div v-if="batchImportError" class="text-[11px] text-atlas-danger">
          {{ batchImportError }}
        </div>
        <div class="flex justify-end">
          <el-button size="small" type="primary" @click="handleBatchImport">
            解析并生成弯曲隧道
          </el-button>
        </div>
      </div>
    </section>

    <!-- 起止经纬度与高程 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="globe" :size="13" />
        <h3 class="twin-section-title">隧道起止经纬度</h3>
      </div>

      <div class="text-[11px] font-600 text-twin-accent">开始坐标（起点洞口）</div>
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">经度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-180"
            :max="180"
            :controls="false"
            :model-value="draftTunnel.startPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => updateDraftPoint('startPoint', { longitude }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纬度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-85"
            :max="85"
            :controls="false"
            :model-value="draftTunnel.startPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => updateDraftPoint('startPoint', { latitude }))"
          />
        </div>
      </div>
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">起点高程 (m)</label>
        <el-input-number
          size="small"
          class="w-full"
          :precision="2"
          :step="1"
          :min="-500"
          :max="8000"
          :model-value="draftTunnel.startPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => updateDraftPoint('startPoint', { elevation }))"
        />
      </div>

      <div class="text-[11px] font-600 text-twin-accent pt-1">结束坐标（终点洞口）</div>
      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">经度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-180"
            :max="180"
            :controls="false"
            :model-value="draftTunnel.endPoint.longitude"
            @update:model-value="(value: unknown) => asNum(value, longitude => updateDraftPoint('endPoint', { longitude }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纬度 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :precision="6"
            :step="0.0005"
            :min="-85"
            :max="85"
            :controls="false"
            :model-value="draftTunnel.endPoint.latitude"
            @update:model-value="(value: unknown) => asNum(value, latitude => updateDraftPoint('endPoint', { latitude }))"
          />
        </div>
      </div>
      <div class="space-y-1">
        <label class="text-[11px] text-twin-muted block">终点高程 (m)</label>
        <el-input-number
          size="small"
          class="w-full"
          :precision="2"
          :step="1"
          :min="-500"
          :max="8000"
          :model-value="draftTunnel.endPoint.elevation"
          @update:model-value="(value: unknown) => asNum(value, elevation => updateDraftPoint('endPoint', { elevation }))"
        />
      </div>
    </section>

    <!-- 快捷轴线反算 -->
    <section class="twin-card p-3 space-y-2.5">
      <div class="studio-section-head">
        <StudioIcon name="ruler" :size="13" />
        <h3 class="twin-section-title">轴线几何解算（双向联动）</h3>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">水平全长 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="50"
            :max="20000"
            :step="20"
            :controls="false"
            :model-value="draftAlignment.horizontalLength"
            @update:model-value="(value: unknown) => asNum(value, horizontalLength => applyDraftVector({ horizontalLength }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">方位角 (°)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="0"
            :max="360"
            :step="1"
            :controls="false"
            :model-value="draftAlignment.headingDeg"
            @update:model-value="(value: unknown) => asNum(value, headingDeg => applyDraftVector({ headingDeg }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">纵坡 (%)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="-10"
            :max="10"
            :step="0.2"
            :precision="2"
            :controls="false"
            :model-value="draftAlignment.gradePercent"
            @update:model-value="(value: unknown) => asNum(value, gradePercent => applyDraftVector({ gradePercent }))"
          />
        </div>
      </div>
      <div class="text-[11px] text-twin-sub tabular">
        空间斜距：{{ draftAlignment.slopeLength }} m · 高差：{{ draftAlignment.elevationDelta }} m · 最大纵坡：{{ draftAlignment.maxAbsGradePercent }}%
      </div>

      <div class="pt-2 border-t border-solid border-white/10 grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">起点引道长度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="60"
            :max="1000"
            :step="20"
            :model-value="draftTunnel.startApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, startApproachLength => updateDraftBody({ startApproachLength }))"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[11px] text-twin-muted block">终点引道长度 (m)</label>
          <el-input-number
            size="small"
            class="w-full"
            :min="60"
            :max="1000"
            :step="20"
            :model-value="draftTunnel.endApproachLength ?? 240"
            @update:model-value="(value: unknown) => asNum(value, endApproachLength => updateDraftBody({ endApproachLength }))"
          />
        </div>
      </div>
    </section>

    <!-- 底部吸底操作栏：避免逐字修改频繁重建 3D 场景 -->
    <div
      class="sticky bottom-0 z-10 p-2.5 rounded-[10px] bg-[#101726]/96 backdrop-blur-md border border-solid shadow-xl space-y-2"
      :class="hasPendingChanges ? 'border-atlas-accent/55' : 'border-white/10'"
    >
      <div v-if="hasPendingChanges" class="flex items-center gap-1.5 text-[11px] text-atlas-warn">
        <span class="w-1.5 h-1.5 rounded-full bg-atlas-warn shrink-0" />
        <span>配置已修改，点击「应用」后更新 3D 场景</span>
      </div>
      <div class="flex items-center gap-2">
        <el-button
          size="small"
          type="primary"
          class="flex-1"
          :disabled="!hasPendingChanges || hasChainageErrors"
          @click="handleApply"
        >
          应用配置
        </el-button>
        <el-button
          size="small"
          :disabled="!hasPendingChanges"
          @click="handleResetDraft"
        >
          还原
        </el-button>
      </div>
    </div>
  </div>
</template>
