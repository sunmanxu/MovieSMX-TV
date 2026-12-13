import { Capacitor } from '@capacitor/core'
import { httpBlob } from './http'

/**
 * 封面走原生网络层取回，再交给页面用 blob 渲染。
 *
 * 为什么要有这一层：安卓 / 鸿蒙的 WebView 对第三方图床的限制不一样——
 * 华为 ArkWeb 会拦明文 http 图、对某些 CDN 的 UA / Referer 校验更严，
 * 表现就是「有片名、没海报，只剩首字占位」。列表数据本身走的是 CapacitorHttp
 * （原生 OkHttp），所以数据能出来、图出不来。这里把图也搬到同一条通道上，
 * 由 OkHttp 去处理 UA、Referer、http/https、证书，WebView 只管画本地 blob。
 *
 * 只在「直连失败过一次」之后才全局切换，正常设备行为不变。
 */

const KEY = 'smx.img.native'
const BLOCK_KEY = 'smx.img.blocked'
/** 一个图床被判定不通之后，多久再重新试一次（不必每次开机都去撞墙） */
const BLOCK_MS = 6 * 60 * 60_000
const MAX = 180

const mem = new Map<string, string>()
const pending = new Map<string, Promise<string>>()
const failed = new Set<string>()
/** 同一个图床连挂几次就判死：电视这边最怕的是每张图都先干等几秒才出占位 */
const hostFails = new Map<string, number>()

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function loadBlocks(): Record<string, number> {
  try {
    return (JSON.parse(localStorage.getItem(BLOCK_KEY) ?? '{}') as Record<string, number>) ?? {}
  } catch {
    return {}
  }
}

let blocks = loadBlocks()

function saveBlocks(): void {
  try {
    localStorage.setItem(BLOCK_KEY, JSON.stringify(blocks))
  } catch {
    /* 写不进去就这次生效 */
  }
}

/**
 * 这个图床在这台电视的网络里能不能取到图。
 *
 * 实测：`ok.zuidapic.com`（采集站七成封面的图床）在电视这条宽带上被按域名掐断——
 * TLS 和明文都直接 RST，WebView 和原生 OkHttp 一样。这种「网络层就不通」的图床，
 * 在 App 里做中转、做重试、换 UA 全都没用（同一台机器同一个出口）。
 * 所以判死之后短时间内直接跳过，别每张图都先等一轮超时再落占位。
 */
export function hostBlocked(url: string): boolean {
  const h = hostOf(url)
  if (!h) return false
  const until = blocks[h]
  if (!until) return false
  if (until > Date.now()) return true
  delete blocks[h]
  saveBlocks()
  return false
}

export function blockHost(url: string): void {
  const h = hostOf(url)
  if (!h) return
  blocks[h] = Date.now() + BLOCK_MS
  saveBlocks()
}

/** 设置里「清空封面黑名单」用：换了网络（比如把电视接到别的线路上）再试一遍 */
export function clearHostBlocks(): string[] {
  const list = Object.keys(blocks)
  blocks = {}
  saveBlocks()
  hostFails.clear()
  recent.clear()
  failed.clear()
  for (const [k, v] of mem) {
    URL.revokeObjectURL(v)
    mem.delete(k)
  }
  return list
}

/** 最近一段时间各图床失败次数（WebView 直连失败也算） */
const recent = new Map<string, number>()

/**
 * 页面层某张图取失败了（onError 来的）。同一个图床短时间内连挂两次，
 * 就判定这条网络到不了它，后面整屏直接画本地海报，不再一张张等超时。
 */
export function noteImgFail(url: string): boolean {
  const h = hostOf(url)
  if (!h) return false
  const n = (recent.get(h) ?? 0) + 1
  recent.set(h, n)
  if (n >= 2) {
    blockHost(url)
    return true
  }
  return false
}

/** 是否已经切到「原生取图」模式（失败一次后自动打开，后面重启也记得） */
export function nativeImgMode(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setNativeImgMode(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式下写不进去就算了 */
  }
}

/** 同一个地址只下一次；成功返回 blob URL，失败返回空串 */
export async function nativeImage(url: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) return ''
  if (!/^https?:\/\//i.test(url)) return ''
  if (failed.has(url)) return ''
  // 这个图床整条网络都不通：立刻认输，让 Poster 直接画占位，不拖八秒
  if (hostBlocked(url)) return ''

  const hit = mem.get(url)
  if (hit) return hit

  const running = pending.get(url)
  if (running) return running

  const job = (async (): Promise<string> => {
    try {
      // 6 秒够了：能取的图 1 秒内就回来，取不到的再怎么等也不会变
      const blob = await httpBlob(url, { timeout: 6000, retries: 0 })
      if (!blob || !blob.size) throw new Error('空图')
      const obj = URL.createObjectURL(blob)
      mem.set(url, obj)
      hostFails.delete(hostOf(url))
      if (mem.size > MAX) {
        const oldest = mem.keys().next().value
        if (oldest) {
          const old = mem.get(oldest)
          if (old) URL.revokeObjectURL(old)
          mem.delete(oldest)
        }
      }
      return obj
    } catch {
      failed.add(url)
      noteImgFail(url)
      return ''
    } finally {
      pending.delete(url)
    }
  })()

  pending.set(url, job)
  return job
}

/** 手动重试某张图（给「全链认输」后的自愈用） */
export function forgetNativeFail(url: string): void {
  failed.delete(url)
}
