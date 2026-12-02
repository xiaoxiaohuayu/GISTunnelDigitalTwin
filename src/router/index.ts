import { computed, ref } from 'vue'

/**
 * 轻量级应用路由标识：
 * - studio-preview: 默认首页，实景三维数字孪生运行监控大屏（/ 或 /studio/preview）
 * - studio: 隧道场景编辑器（/studio）
 * - studio-control: 独立机电与设施集控台（/studio/control，支持 WebSocket / BroadcastChannel 实时联动）
 */
export type AppRouteName = 'studio-preview' | 'studio' | 'studio-control'

export interface RouteRecord {
  name: AppRouteName
  path: string
  title: string
}

export const APP_ROUTES: readonly RouteRecord[] = [
  { name: 'studio-preview', path: '/studio/preview', title: '隧道实景数字孪生监控' },
  { name: 'studio', path: '/studio', title: '隧道场景编辑器' },
  { name: 'studio-control', path: '/studio/control', title: '隧道设备集控中心' },
] as const

const STUDIO_PATH_ALIASES = new Set(['/studio', '/scene-editor', '/tunnel-editor'])
const STUDIO_PREVIEW_PATH_ALIASES = new Set(['/', '/studio/preview', '/scene-preview', '/tunnel-preview'])
const STUDIO_CONTROL_PATH_ALIASES = new Set(['/studio/control', '/control', '/control-center'])

function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\/+$/, '') || '/'
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`
}

/**
 * 同时兼容 History 路径与 Hash 路径，根路径 `/` 默认进入实景预览 `/studio/preview`。
 */
function resolveRouteFromLocation(): AppRouteName {
  if (typeof window === 'undefined') return 'studio-preview'

  const hashPath = window.location.hash.replace(/^#/, '')
  if (hashPath) {
    const normalizedHash = normalizePath(hashPath.split('?')[0] ?? '/')
    if (STUDIO_CONTROL_PATH_ALIASES.has(normalizedHash)) return 'studio-control'
    if (STUDIO_PATH_ALIASES.has(normalizedHash)) return 'studio'
    if (STUDIO_PREVIEW_PATH_ALIASES.has(normalizedHash)) return 'studio-preview'
  }

  const normalizedPathname = normalizePath(window.location.pathname)
  if (STUDIO_CONTROL_PATH_ALIASES.has(normalizedPathname)) return 'studio-control'
  if (STUDIO_PATH_ALIASES.has(normalizedPathname)) return 'studio'
  return 'studio-preview'
}

const currentRouteName = ref<AppRouteName>(resolveRouteFromLocation())
let listenersBound = false

function syncFromBrowser(): void {
  const next = resolveRouteFromLocation()
  currentRouteName.value = next
  const matched = APP_ROUTES.find(route => route.name === next)
  if (matched && typeof document !== 'undefined') {
    document.title = matched.title
  }
}

export function initAppRouter(): void {
  if (listenersBound || typeof window === 'undefined') return
  listenersBound = true
  window.addEventListener('popstate', syncFromBrowser)
  window.addEventListener('hashchange', syncFromBrowser)
  syncFromBrowser()
}

export function navigateTo(routeName: AppRouteName): void {
  if (typeof window === 'undefined') return
  const target = APP_ROUTES.find(route => route.name === routeName) ?? APP_ROUTES[0]!
  currentRouteName.value = target.name
  document.title = target.title

  if (window.location.protocol !== 'file:') {
    window.history.pushState({ route: target.name }, '', target.path)
  } else {
    window.location.hash = `#${target.path}`
  }
}

export function useAppRouter() {
  initAppRouter()
  return {
    currentRouteName: computed(() => currentRouteName.value),
    isStudioRoute: computed(() => currentRouteName.value === 'studio'),
    isStudioPreviewRoute: computed(() => currentRouteName.value === 'studio-preview'),
    isStudioControlRoute: computed(() => currentRouteName.value === 'studio-control'),
    navigateTo,
  }
}
