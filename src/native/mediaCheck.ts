/**
 * 播放前预检。
 *
 * 各采集站背后的播放 CDN 会按出口 IP 封区域，同一个站不同片子可能挂在不同域名上，
 * 有的通、有的直接 403。等播放器自己报错要十几秒，用户对着黑屏。
 *
 * 预检分三步，一步步往下探：
 *   1. 拉播放列表（m3u8）
 *   2. 如果是 master 列表，再拉第一个子列表
 *   3. 从子列表里取第一个分片，试拉前 16KB
 * 三步都通才算「这条线路能播」，403 / 连接重置就记下这个域名，下次直接跳过。
 */
import { httpBuffer, httpText } from './http'

const BAD_KEY = 'moviesmx:bad-cdn'
/** 域名黑名单有效期：过了就再试一次，免得 CDN 换了策略还一直被记着 */
const BAD_TTL = 12 * 3600_000

type BadMap = Record<string, number>

function loadBad(): BadMap {
  try {
    const raw = localStorage.getItem(BAD_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as BadMap
    const now = Date.now()
    const clean: BadMap = {}
    for (const [host, at] of Object.entries(data)) {
      if (typeof at === 'number' && now - at < BAD_TTL) clean[host] = at
    }
    return clean
  } catch {
    return {}
  }
}

function saveBad(map: BadMap): void {
  try {
    localStorage.setItem(BAD_KEY, JSON.stringify(map))
  } catch {
    /* 存不进去只影响跳过速度 */
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export function isBadCdn(url: string): boolean {
  const host = hostOf(url)
  return Boolean(host && loadBad()[host])
}

function markBad(url: string): void {
  const host = hostOf(url)
  if (!host) return
  const map = loadBad()
  map[host] = Date.now()
  saveBad(map)
}

/** 被封的典型回应：403、连接被重置、读不到数据 */
function looksBlocked(msg: string): boolean {
  return /HTTP 40[13]|403|reset|unexpected end of stream|ECONNRESET|Failed to fetch/i.test(msg)
}

function absUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

/** m3u8 里第一条不是注释的地址（子列表或分片） */
function firstUri(txt: string): string | undefined {
  return txt
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}

export interface CheckResult {
  ok: boolean
  error?: string
  /** 是被 CDN 按区域拒了，而不是片源本身有问题 */
  blocked?: boolean
  /** 拉播放列表 + 首分片的网络耗时（毫秒） */
  ms?: number
  /** 首分片持续吞吐（KB/s）：256KB 测速，测不动记 0，只探首包的路子会漏掉慢源 */
  kbps?: number
  /** 播放列表里声明的最高分辨率（用于可播线路排序） */
  width?: number
  height?: number
  area?: number
}

/** 测速分片大小：256KB 足够看出源是「几十 KB/s」还是「几百 KB/s 以上」 */
const SPEED_BYTES = 256 * 1024
/** 测速总时限：7 秒读不完 256KB 基本就低于 40KB/s，这种源排到最后 */
const SPEED_LIMIT_MS = 7000

/** 拉 256KB 看持续吞吐（KB/s）；超时或失败返回 0（代表很慢），其它错误返回 undefined */
async function measureThroughput(
  url: string,
  referer?: string,
  extraHeaders?: Record<string, string>
): Promise<number | undefined> {
  const t0 = Date.now()
  const job = httpBuffer(url, {
    timeout: SPEED_LIMIT_MS,
    referer,
    retries: 0,
    headers: { ...(extraHeaders ?? {}), Range: `bytes=0-${SPEED_BYTES - 1}` }
  })
    .then((buf) => ({ buf }))
    .catch(() => null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<{ buf: ArrayBuffer | null }>((resolve) => {
    timer = setTimeout(() => resolve({ buf: null }), SPEED_LIMIT_MS)
  })
  const r = await Promise.race([job, idle])
  if (timer) clearTimeout(timer)
  if (!r?.buf || r.buf.byteLength <= 0) return 0
  const ms = Math.max(1, Date.now() - t0)
  return Math.round(r.buf.byteLength / 1024 / (ms / 1000))
}

function coverResolution(text: string, url: string): { width: number; height: number; area: number } | undefined {
  let width = 0
  let height = 0
  const re = /RESOLUTION=(\d{2,5})x(\d{2,5})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const w = Number(m[1]) || 0
    const h = Number(m[2]) || 0
    if (w * h > width * height) {
      width = w
      height = h
    }
  }
  if (!height) {
    // 有些直链/子列表不写 RESOLUTION，只能从地址里的 1080p / 720p 兜底
    const hit = /(?:^|[^0-9])(2160|1440|1080|720|576|480|360)[pP]/.exec(url)
    if (hit) {
      height = Number(hit[1]) || 0
      width = height ? Math.round((height * 16) / 9) : 0
    }
  }
  if (!width || !height) return undefined
  return { width, height, area: width * height }
}

export async function checkMedia(
  url: string,
  referer?: string,
  extraHeaders?: Record<string, string>,
  opts?: { speed?: boolean }
): Promise<CheckResult> {
  const measureSpeed = opts?.speed !== false
  if (!/^https?:\/\//i.test(url)) return { ok: true, ms: 0 }
  if (isBadCdn(url)) return { ok: false, error: '这个域名在本机被封了', blocked: true, ms: 0 }
  const t0 = Date.now()
  try {
    let base = url
    const isM3u8 = /\.m3u8(\?|#|$)/i.test(base)
    if (!isM3u8) {
      // 直链（mp4/flv/mkv/ts 等）：只拉前 2KB 确认能出数据，不整段下载
      const buf = await httpBuffer(base, {
        timeout: 9000,
        referer,
        headers: { ...(extraHeaders ?? {}), Range: 'bytes=0-2047' }
      })
      if (!buf || buf.byteLength <= 0) return { ok: false, error: '直链没有返回数据', ms: Date.now() - t0 }
      return { ok: true, ms: Date.now() - t0, ...coverResolution('', base) }
    }
    let txt = await httpText(base, { timeout: 7000, referer, retries: 0, headers: extraHeaders })
    if (!/#EXTM3U/i.test(txt)) return { ok: false, error: '返回的不是播放列表', ms: Date.now() - t0 }
    let resolution = coverResolution(txt, base)

    // master 列表：先把第一个子列表也拉下来
    if (txt.includes('#EXT-X-STREAM-INF')) {
      const sub = firstUri(txt)
      if (sub) {
        base = absUrl(base, sub)
        txt = await httpText(base, { timeout: 7000, referer, retries: 0, headers: extraHeaders })
        const subRes = coverResolution(txt, base)
        if (subRes && (!resolution || subRes.area > resolution.area)) resolution = subRes
      }
    }

    // 真正的分片能不能下：这一层过了，播放器就基本不会卡在黑屏
    const seg = firstUri(txt)
    if (!seg) return { ok: true, ms: Date.now() - t0, ...resolution }
    const segUrl = absUrl(base, seg)
    await httpBuffer(segUrl, {
      timeout: 9000,
      referer,
      headers: { ...(extraHeaders ?? {}), Range: 'bytes=0-16383' }
    })
    // 只探首包分不出「能播」和「卡成幻灯片」：再拉 256KB 看持续吞吐
    const kbps = measureSpeed ? await measureThroughput(segUrl, referer, extraHeaders) : undefined
    return { ok: true, ms: Date.now() - t0, kbps, ...resolution }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    const blocked = looksBlocked(msg)
    if (blocked) markBad(url)
    return { ok: false, error: msg, blocked, ms: Date.now() - t0 }
  }
}
