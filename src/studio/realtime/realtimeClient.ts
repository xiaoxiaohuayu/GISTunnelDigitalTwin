// @env browser
/**
 * 隧道数字孪生实时通信客户端（WebSocket + 本地 BroadcastChannel 双通道）
 *
 * - broadcast 模式：同浏览器跨标签页实时联动（/studio/control 控 /studio/preview），零后端即开即用；
 * - ws 模式：对接真实 WebSocket 服务端，支持自动指数退避重连、连接状态上报与同源消息防回环。
 */
import {
  isTunnelRealtimeMessage,
  type RealtimeSourceMeta,
  type TunnelRealtimeMessage,
} from './realtimeProtocol'

export type RealtimeTransportMode = 'broadcast' | 'ws'
export type RealtimeConnectionStatus = 'connected' | 'connecting' | 'disconnected' | 'error'

export interface RealtimeConnectionInfo {
  mode: RealtimeTransportMode
  status: RealtimeConnectionStatus
  wsUrl: string
  detail: string
}

export interface TunnelRealtimeClientOptions {
  role: 'preview' | 'control'
  channelName?: string
  initialMode?: RealtimeTransportMode
  wsUrl?: string
}

export interface TunnelRealtimeClient {
  readonly source: RealtimeSourceMeta
  getInfo: () => RealtimeConnectionInfo
  connect: (mode: RealtimeTransportMode, wsUrl?: string) => void
  send: (message: TunnelRealtimeMessage) => boolean
  onMessage: (listener: (message: TunnelRealtimeMessage) => void) => () => void
  onStatusChange: (listener: (info: RealtimeConnectionInfo) => void) => () => void
  dispose: () => void
}

const DEFAULT_CHANNEL_NAME = 'codex-aigis:tunnel-realtime:v1'
const STORAGE_KEY_WS_URL = 'codex-aigis:studio:realtime:wsUrl'
const STORAGE_KEY_MODE = 'codex-aigis:studio:realtime:mode'

export function readStoredRealtimePreference(defaultWsUrl = ''): {
  mode: RealtimeTransportMode
  wsUrl: string
} {
  if (typeof window === 'undefined') {
    return { mode: defaultWsUrl ? 'ws' : 'broadcast', wsUrl: defaultWsUrl }
  }
  const savedUrl = window.localStorage.getItem(STORAGE_KEY_WS_URL)?.trim() ?? ''
  const wsUrl = savedUrl || defaultWsUrl.trim()
  const savedMode = window.localStorage.getItem(STORAGE_KEY_MODE)
  const mode: RealtimeTransportMode =
    savedMode === 'ws' && wsUrl
      ? 'ws'
      : savedMode === 'broadcast'
        ? 'broadcast'
        : wsUrl
          ? 'ws'
          : 'broadcast'
  return { mode, wsUrl }
}

export function saveRealtimePreference(mode: RealtimeTransportMode, wsUrl: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY_MODE, mode)
    window.localStorage.setItem(STORAGE_KEY_WS_URL, wsUrl.trim())
  } catch {
    // 忽略无痕模式存储限制
  }
}

export function createTunnelRealtimeClient(options: TunnelRealtimeClientOptions): TunnelRealtimeClient {
  const clientId = `${options.role}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const source: RealtimeSourceMeta = { clientId, role: options.role }
  const channelName = options.channelName ?? DEFAULT_CHANNEL_NAME

  const messageListeners = new Set<(message: TunnelRealtimeMessage) => void>()
  const statusListeners = new Set<(info: RealtimeConnectionInfo) => void>()

  let mode: RealtimeTransportMode = options.initialMode ?? 'broadcast'
  let wsUrl = (options.wsUrl ?? '').trim()
  let status: RealtimeConnectionStatus = 'disconnected'
  let detail = '未连接'
  let disposed = false

  let channel: BroadcastChannel | null = null
  let socket: WebSocket | null = null
  let reconnectTimer: number | null = null
  let reconnectAttempt = 0

  function emitStatus(nextStatus: RealtimeConnectionStatus, nextDetail: string): void {
    status = nextStatus
    detail = nextDetail
    const info = getInfo()
    for (const listener of statusListeners) {
      listener(info)
    }
  }

  function dispatchIncoming(raw: unknown): void {
    if (!isTunnelRealtimeMessage(raw)) return
    if (raw.source.clientId === clientId) return
    for (const listener of messageListeners) {
      listener(raw)
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function teardownTransport(): void {
    clearReconnectTimer()
    if (channel) {
      channel.close()
      channel = null
    }
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        socket.close()
      } catch {
        // 忽略关闭异常
      }
      socket = null
    }
  }

  function connectBroadcast(): void {
    teardownTransport()
    if (typeof BroadcastChannel === 'undefined') {
      emitStatus('error', '当前浏览器不支持 BroadcastChannel，请切换 WebSocket 模式')
      return
    }
    channel = new BroadcastChannel(channelName)
    channel.onmessage = event => {
      dispatchIncoming(event.data)
    }
    emitStatus('connected', '本地多标签页实时联动已就绪')
  }

  function scheduleWsReconnect(): void {
    if (disposed || mode !== 'ws' || !wsUrl) return
    clearReconnectTimer()
    const delayMs = Math.min(10000, 1500 * Math.pow(1.6, reconnectAttempt))
    reconnectAttempt += 1
    emitStatus('connecting', `连接已断开，${(delayMs / 1000).toFixed(1)}s 后自动重连…`)
    reconnectTimer = window.setTimeout(() => {
      connectWebSocket()
    }, delayMs)
  }

  function connectWebSocket(): void {
    teardownTransport()
    if (!wsUrl) {
      emitStatus('error', '请先填写 WebSocket 地址（如 ws://127.0.0.1:8765）')
      return
    }
    emitStatus('connecting', `正在连接 ${wsUrl} …`)
    try {
      const ws = new WebSocket(wsUrl)
      socket = ws
      ws.onopen = () => {
        if (disposed || socket !== ws) return
        reconnectAttempt = 0
        emitStatus('connected', `WebSocket 已连接（${wsUrl}）`)
      }
      ws.onmessage = event => {
        if (disposed || socket !== ws) return
        try {
          const parsed = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
          dispatchIncoming(parsed)
        } catch {
          // 忽略非 JSON 心跳帧
        }
      }
      ws.onerror = () => {
        if (disposed || socket !== ws) return
        emitStatus('error', `WebSocket 连接异常（${wsUrl}）`)
      }
      ws.onclose = () => {
        if (disposed || socket !== ws) return
        socket = null
        scheduleWsReconnect()
      }
    } catch (err) {
      emitStatus('error', `无法建立 WebSocket：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function connect(nextMode: RealtimeTransportMode, nextWsUrl?: string): void {
    if (disposed) return
    mode = nextMode
    if (nextWsUrl !== undefined) {
      wsUrl = nextWsUrl.trim()
    }
    reconnectAttempt = 0
    if (mode === 'ws') {
      connectWebSocket()
    } else {
      connectBroadcast()
    }
  }

  function send(message: TunnelRealtimeMessage): boolean {
    if (disposed) return false
    if (mode === 'broadcast') {
      if (!channel) return false
      try {
        channel.postMessage(message)
        return true
      } catch {
        return false
      }
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  function getInfo(): RealtimeConnectionInfo {
    return { mode, status, wsUrl, detail }
  }

  return {
    source,
    getInfo,
    connect,
    send,
    onMessage(listener) {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onStatusChange(listener) {
      statusListeners.add(listener)
      listener(getInfo())
      return () => statusListeners.delete(listener)
    },
    dispose() {
      disposed = true
      teardownTransport()
      messageListeners.clear()
      statusListeners.clear()
    },
  }
}
