#!/usr/bin/env node
/**
 * 零依赖静态服务器：把构建产物 dist/ 跑起来。
 *
 * 用法：
 *   node scripts/serve-dist.mjs
 *   node scripts/serve-dist.mjs --port 8080 --host 0.0.0.0
 *   PORT=8080 node scripts/serve-dist.mjs
 *
 * 特性：
 *   - 正确的 MIME（.js/.css/.json/.glb/.wasm/.ktx2 ...）
 *   - SPA 回退到 index.html（支持 /studio、/studio/control 直接访问）
 *   - 兼容 vite base: './'：深层路径下相对资源（/studio/assets/...）自动回落到 dist 根目录
 *   - ETag / Last-Modified / 304、Range 请求、gzip
 *   - 哈希资源长缓存，index.html 与 config.json 不缓存
 */
import { createReadStream, promises as fs } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { createGzip } from 'node:zlib'

const DEFAULT_PORT = 4173
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_DIR = 'dist'

const MIME_TYPES = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.terrain': 'application/vnd.quantized-mesh',
}))

const COMPRESSIBLE = new Set([
  'text/html; charset=utf-8',
  'text/javascript; charset=utf-8',
  'text/css; charset=utf-8',
  'application/json; charset=utf-8',
  'image/svg+xml',
  'text/plain; charset=utf-8',
  'application/xml; charset=utf-8',
  'model/gltf+json',
])

function parseArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('-')) {
      options.dir = arg
      continue
    }
    const [flag, inlineValue] = arg.split('=', 2)
    const key = flag.replace(/^--?/, '')
    const value = inlineValue ?? argv[++i]
    if (key === 'port' || key === 'p') options.port = value
    else if (key === 'host' || key === 'h') options.host = value
    else if (key === 'dir' || key === 'd') options.dir = value
    else if (key === 'help') options.help = true
    else throw new Error(`未知参数: ${arg}`)
  }
  return options
}

function printHelp() {
  console.log(`
把 dist 静态产物跑起来

用法:
  node scripts/serve-dist.mjs [选项]

选项:
  --port, -p <端口>   监听端口，默认 ${DEFAULT_PORT}（也可用环境变量 PORT）
  --host, -h <主机>   监听地址，默认 ${DEFAULT_HOST}（也可用环境变量 HOST）
  --dir,  -d <目录>   构建产物目录，默认 ${DEFAULT_DIR}
  --help              显示帮助
`)
}

function parsePort(raw) {
  if (raw === undefined || raw === '') return DEFAULT_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`端口不合法: ${raw}`)
  }
  return port
}

function createLogger() {
  return (req, res, startedAt, size, encoding) => {
    const ms = Date.now() - startedAt
    const length = size ?? '-'
    const gzip = encoding ? ' gzip' : ''
    console.log(`${req.method} ${res.statusCode} ${req.url} ${length}B${gzip} ${ms}ms`)
  }
}

function pipeFile(stream, res) {
  stream.on('error', error => {
    console.error(`读取文件失败: ${error.message}`)
    res.destroy(error)
  })
  stream.pipe(res)
}

/** 把 URL 路径安全地解析到静态根目录内，越界返回 null。 */
function resolveInside(root, relativePath) {
  const resolved = path.resolve(root, `.${path.sep}${relativePath}`)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null
  return resolved
}

async function statFile(filePath) {
  try {
    const stats = await fs.stat(filePath)
    return stats.isFile() ? stats : null
  } catch {
    return null
  }
}

/**
 * 依次尝试：原始路径 → 去掉开头若干段后的路径。
 * 用于兼容 base: './' 时深层路由（/studio/control）下的相对资源请求。
 */
async function findFile(root, relativePath) {
  const segments = relativePath.split('/').filter(Boolean)
  for (let i = 0; i < segments.length; i++) {
    const candidate = resolveInside(root, segments.slice(i).join('/'))
    if (!candidate) continue
    const stats = await statFile(candidate)
    if (stats) return { filePath: candidate, stats, relativePath: segments.slice(i).join('/') }
  }
  return null
}

function etagFor(stats, encoding) {
  const base = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}`
  return `${base}${encoding ? `-${encoding}` : ''}"`
}

function isNotModified(req, etag, mtimeMs) {
  const ifNoneMatch = req.headers['if-none-match']
  if (ifNoneMatch) {
    if (ifNoneMatch === '*') return true
    return ifNoneMatch.split(',').some(tag => tag.trim() === etag)
  }
  const ifModifiedSince = req.headers['if-modified-since']
  if (ifModifiedSince) {
    const since = Date.parse(ifModifiedSince)
    if (!Number.isNaN(since)) return Math.floor(mtimeMs / 1000) * 1000 <= since
  }
  return false
}

/** 只支持单段 Range，多段或非法值返回 null / 'invalid'。 */
function parseRange(rangeHeader, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return 'invalid'

  let start
  let end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) return 'invalid'
    if (start >= size) return 'invalid'
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

function cacheControlFor(relativePath) {
  if (relativePath.startsWith('assets/')) return 'public, max-age=31536000, immutable'
  if (relativePath === 'index.html' || relativePath === 'config.json') return 'no-cache'
  return 'public, max-age=0, must-revalidate'
}

function sendText(res, status, message, extraHeaders = {}) {
  const body = `${message}\n`
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function createRequestHandler(root, log) {
  const indexPath = path.join(root, 'index.html')

  return async function handleRequest(req, res) {
    const startedAt = Date.now()
    const sent = { size: null, encoding: null }

    res.on('finish', () => log(req, res, startedAt, sent.size, sent.encoding))

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, '405 Method Not Allowed', { allow: 'GET, HEAD' })
      return
    }

    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    } catch {
      sendText(res, 400, '400 Bad Request')
      return
    }
    if (pathname.includes('\0')) {
      sendText(res, 400, '400 Bad Request')
      return
    }

    let relativePath = pathname.replace(/^\/+/, '')
    if (relativePath === '' || relativePath.endsWith('/')) relativePath += 'index.html'

    const found = await findFile(root, relativePath)

    // 找不到实体文件时：无扩展名视为前端路由，回退 index.html
    if (!found) {
      const hasExtension = path.posix.extname(relativePath) !== ''
      if (!hasExtension) {
        const stats = await statFile(indexPath)
        if (stats) {
          await serveFile(req, res, indexPath, 'index.html', stats, sent)
          return
        }
      }
      sendText(res, 404, '404 Not Found')
      return
    }

    await serveFile(req, res, found.filePath, found.relativePath, found.stats, sent)
  }

  async function serveFile(req, res, filePath, relativePath, stats, sent) {
    const ext = path.extname(filePath).toLowerCase()
    const contentType = MIME_TYPES.get(ext) ?? 'application/octet-stream'
    const isHead = req.method === 'HEAD'
    const rangeHeader = req.headers.range
    const canCompress = !rangeHeader
      && COMPRESSIBLE.has(contentType)
      && stats.size >= 1024
      && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')

    const encoding = canCompress ? 'gzip' : null
    const etag = etagFor(stats, encoding)

    if (isNotModified(req, etag, stats.mtimeMs)) {
      res.writeHead(304, {
        etag,
        'last-modified': stats.mtime.toUTCString(),
        'cache-control': cacheControlFor(relativePath),
      })
      res.end()
      return
    }

    const headers = {
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'cache-control': cacheControlFor(relativePath),
      'last-modified': stats.mtime.toUTCString(),
      etag,
      'x-content-type-options': 'nosniff',
    }

    if (rangeHeader) {
      const range = parseRange(rangeHeader, stats.size)
      if (range === 'invalid') {
        res.writeHead(416, { ...headers, 'content-range': `bytes */${stats.size}` })
        res.end()
        return
      }
      const { start, end } = range
      const length = end - start + 1
      sent.size = length
      res.writeHead(206, {
        ...headers,
        'content-range': `bytes ${start}-${end}/${stats.size}`,
        'content-length': length,
      })
      if (isHead) {
        res.end()
        return
      }
      pipeFile(createReadStream(filePath, { start, end }), res)
      return
    }

    if (encoding) {
      const gzipHeaders = { ...headers }
      delete gzipHeaders['accept-ranges']
      res.writeHead(200, { ...gzipHeaders, 'content-encoding': encoding, vary: 'Accept-Encoding' })
      if (isHead) {
        res.end()
        return
      }
      sent.encoding = encoding
      const source = createReadStream(filePath)
      const gzip = createGzip()
      source.on('error', error => {
        console.error(`读取文件失败: ${error.message}`)
        res.destroy(error)
      })
      gzip.on('error', error => res.destroy(error))
      source.pipe(gzip).pipe(res)
      return
    }

    sent.size = stats.size
    res.writeHead(200, { ...headers, 'content-length': stats.size })
    if (isHead) {
      res.end()
      return
    }
    pipeFile(createReadStream(filePath), res)
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }

  const port = parsePort(args.port ?? process.env.PORT)
  const host = args.host ?? process.env.HOST ?? DEFAULT_HOST
  const dir = path.resolve(process.cwd(), args.dir ?? process.env.DIST_DIR ?? DEFAULT_DIR)

  let root
  try {
    root = await fs.realpath(dir)
  } catch {
    throw new Error(`找不到构建产物目录: ${dir}\n请先运行 pnpm build`)
  }

  const indexStats = await statFile(path.join(root, 'index.html'))
  if (!indexStats) {
    throw new Error(`${root} 下没有 index.html，请先运行 pnpm build`)
  }

  const log = createLogger()
  const server = http.createServer(createRequestHandler(root, log))
  server.keepAliveTimeout = 65_000

  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 已被占用，请换一个端口：node scripts/serve-dist.mjs --port 8080`)
    } else {
      console.error(`服务启动失败: ${error.message}`)
    }
    process.exitCode = 1
  })

  server.listen(port, host, () => {
    const address = server.address()
    const actualPort = typeof address === 'object' && address ? address.port : port
    const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
    const base = `http://${displayHost}:${actualPort}`
    console.log(`\n  dist 静态服务已启动`)
    console.log(`  根目录: ${root}`)
    console.log(`  预览大屏: ${base}/`)
    console.log(`  场景编辑器: ${base}/studio`)
    console.log(`  设备集控台: ${base}/studio/control`)
    if (host === '0.0.0.0' || host === '::') {
      console.log(`  局域网访问: http://<你的局域网 IP>:${actualPort}`)
    }
    console.log(`\n  按 Ctrl+C 停止\n`)
  })

  const shutdown = () => {
    console.log('\n正在关闭服务...')
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
