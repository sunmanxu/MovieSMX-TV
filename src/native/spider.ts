import { Capacitor, registerPlugin } from '@capacitor/core'
import type { Site } from '@shared/types'

/**
 * TVBox Java Spider（csp_）运行时桥。
 *
 * 桌面版是启动本机 Java 21 ApiServer；Android TV 端不能直接跑 JVM，
 * 由原生插件 TvSpider 用 DexClassLoader + 内置 Meow 运行时兜底。
 * JS 侧负责把订阅里同组的 jar 站点整理成 ApiServer 需要的 config 结构。
 */

export interface TvSpiderPlugin {
  status(): Promise<{ ok: boolean; backend?: string; error?: string }>
  request(options: {
    key: string
    config: { spider: string; sites: SpiderPeerSite[] }
    action: string
    params: Record<string, unknown>
  }): Promise<{ result?: Record<string, unknown>; error?: string }>
}

const TvSpider = registerPlugin<TvSpiderPlugin>('TvSpider')

export interface SpiderPeerSite {
  key: string
  name: string
  api: string
  type: number
  ext?: unknown
  jar?: string
}

export interface SpiderRuntimeStatus {
  ok: boolean
  backend: string
  error?: string
}

let peerResolver: ((site: Site) => Site[]) | null = null
export function setSpiderPeerResolver(fn: (site: Site) => Site[]): void {
  peerResolver = fn
}

export function absoluteRuntimeUrl(value: string | undefined, base: string): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const m = /^(.*?)(;md5;.*)?$/i.exec(raw)
  const spec = (m?.[1] ?? raw).trim()
  const suffix = m?.[2] ?? ''
  if (/^(https?:|file:|content:)/i.test(spec)) return spec + suffix
  if (!spec) return ''
  try {
    if (/^https?:\/\//i.test(base)) return new URL(spec, base).toString() + suffix
  } catch {
    /* ignore */
  }
  return raw
}

function parseExt(value: string | undefined): unknown {
  if (value === undefined) return undefined
  const text = value.trim()
  if (/^[{[]/.test(text)) {
    try {
      return JSON.parse(text) as unknown
    } catch {
      return value
    }
  }
  return value
}

function buildRuntimeConfig(site: Site): {
  key: string
  config: { spider: string; sites: SpiderPeerSite[] }
} {
  const peers = (peerResolver?.(site) ?? [site]).filter((p) => p.kind === 'jar')
  if (!peers.length) peers.push(site)
  const base = site.configUrl || ''
  const rootSource = site.spider || peers.find((p) => p.spider)?.spider || site.jar || ''
  const rootSpider = absoluteRuntimeUrl(rootSource, base)
  const runtimeSites: SpiderPeerSite[] = []
  const seen = new Set<string>()
  for (const p of peers) {
    const key = String(p.runtimeKey || p.id || '').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const item: SpiderPeerSite = {
      key,
      name: p.name || key,
      api: p.api,
      type: 3
    }
    const ext = parseExt(p.ext)
    if (ext !== undefined) item.ext = ext
    if (p.jar) {
      const jar = absoluteRuntimeUrl(p.jar, p.configUrl || base)
      if (jar) item.jar = jar
    }
    runtimeSites.push(item)
  }
  const key = String(site.runtimeKey || site.id || '').trim() || site.api.replace(/^csp_/i, '')
  return {
    key,
    config: { spider: rootSpider || absoluteRuntimeUrl(site.jar || '', base), sites: runtimeSites }
  }
}

let statusCache: { at: number; value: SpiderRuntimeStatus } | null = null

export async function spiderRuntimeStatus(force = false): Promise<SpiderRuntimeStatus> {
  if (!force && statusCache && Date.now() - statusCache.at < 30_000) return statusCache.value
  let value: SpiderRuntimeStatus
  if (!Capacitor.isNativePlatform()) {
    value = { ok: false, backend: 'none', error: '当前环境没有 Java Spider 运行时' }
  } else {
    try {
      const r = await TvSpider.status()
      value = {
        ok: !!r?.ok,
        backend: r?.backend || 'android',
        error: r?.ok ? undefined : r?.error || 'Java Spider 运行时未就绪'
      }
    } catch (err) {
      value = {
        ok: false,
        backend: 'none',
        error: `Java Spider 原生插件不可用：${(err as Error)?.message || '未注册'}`
      }
    }
  }
  statusCache = { at: Date.now(), value }
  return value
}

export function spiderRuntimeStatusSync(): SpiderRuntimeStatus | null {
  return statusCache?.value ?? null
}

export function invalidateSpiderStatus(): void {
  statusCache = null
}

export async function spiderRequest(
  site: Site,
  action: 'home' | 'category' | 'search' | 'detail' | 'play',
  body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  if (site.kind !== 'jar') throw new Error('不是 Java Spider 站点')
  const status = await spiderRuntimeStatus()
  if (!status.ok) throw new Error(status.error || 'Java Spider 运行时未就绪')
  const built = buildRuntimeConfig(site)
  try {
    const resp = await TvSpider.request({
      key: built.key,
      config: built.config,
      action,
      params: body
    })
    if (resp?.error) throw new Error(resp.error)
    const result = (resp?.result || {}) as Record<string, unknown>
    if (action === 'play' && typeof result.url === 'string' && result.url) {
      let headers = (result.header ?? result.headers) as unknown
      if (typeof headers === 'string') {
        try {
          headers = JSON.parse(headers) as unknown
        } catch {
          headers = undefined
        }
      }
      if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
        const h = headers as Record<string, string>
        // TV 端播放器没法给单个源塞自定义头时，把 header 一起丢给原生 HTTP 代理会由插件处理；
        // 这里先只保留 url，原生插件如支持代理会在 url 上带本地代理地址。
      }
    }
    return result
  } catch (err) {
    throw new Error((err as Error)?.message || 'Java Spider 请求失败')
  }
}

export async function probeSpiderSite(
  site: Site,
  timeout = 10000
): Promise<{ ok: boolean; ms: number; error?: string; runtime: string }> {
  const t0 = Date.now()
  const status = await spiderRuntimeStatus()
  if (!status.ok) {
    return {
      ok: false,
      ms: Date.now() - t0,
      error: status.error || 'Java Spider 运行时未就绪',
      runtime: `Java Spider: ${status.error || '不可用'}`
    }
  }
  try {
    await Promise.race([
      spiderRequest(site, 'home', {}),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Java Spider 响应超时')), timeout))
    ])
    return {
      ok: true,
      ms: Date.now() - t0,
      runtime: `Java Spider (${status.backend})`
    }
  } catch (err) {
    return {
      ok: false,
      ms: Date.now() - t0,
      error: (err as Error)?.message || 'Java Spider 请求失败',
      runtime: `Java Spider (${status.backend})`
    }
  }
}