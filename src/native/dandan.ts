/**
 * 弹弹 play（dandanplay）直连弹幕源。
 *
 * 走安卓原生 CapacitorHttp（OkHttp），不受 WebView CORS 限制，也便于带自定义 UA 和签名头。
 * 官方接口优先：
 *   https://api.dandanplay.net/api
 * 官方需要 X-AppId / X-Timestamp / X-Signature 签名，且 withRelated=true 会合并关联弹幕
 * （例如巴哈 Gamer）；镜像漏掉这层关联，只在官方失败或这一集确实为空时兜底。
 * 镜像：
 *   https://api.danmaku.weeblify.app/ddp/v1?path=<encodeURIComponent(apiPath)>
 *
 * 自动匹配流程：
 * 1. 仅当 typeName / classes 明确是动漫（动漫/动画/番剧/国漫/日漫/OVA/OAD）时，
 *    先走 Bangumi 搜索 → 弹弹 play /v2/bangumi/bgmtv/{id} 映射 animeId，映射结果落盘缓存
 * 2. 非动漫或映射失败时，用片名直搜弹弹 play（/v2/search/anime），严格按季数/片名/年份筛选
 * 3. 取番剧详情，按集数找 episodeId，再拉评论：官方签名接口优先，镜像只在失败/为空时兜底
 *
 * 这里的网络请求都带独立超时；外层再套总超时，弹弹 play 挂掉不会把播放器拖死。
 */

import type { DanmakuFetchOptions, DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'
import { httpJson, httpPostJson } from './http'

const OFFICIAL_BASE = 'https://api.dandanplay.net/api'
const MIRROR = 'https://api.danmaku.weeblify.app/ddp/v1?path='
const BGM_UA = 'MovieSMX/1.3.7 (https://sunmanxu.cn)'

/**
 * 弹弹 play 客户端凭据：默认内置 PC 版同一套；可在本地覆盖
 * （localStorage：smx.dandan.appId / smx.dandan.appKey）。不要把这两个值打到日志里。
 */
const DANDAN_APPID_STORE = 'smx.dandan.appId'
const DANDAN_APPKEY_STORE = 'smx.dandan.appKey'
const DEFAULT_DANDAN_APPID = 'qb998n8g3u'
const DEFAULT_DANDAN_APPKEY = '4y2waS6A6yb4uw7Dhd9pmdTzvrF7YUsg'

const SEARCH_TIMEOUT = 6000
const DETAIL_TIMEOUT = 6000
/** 热门番一集弹幕能到 1 万条以上（约 1MB），官方接口在慢网络下要 20 秒以上，别过早判死 */
const OFFICIAL_COMMENT_TIMEOUT = 32000
const MIRROR_COMMENT_TIMEOUT = 10000
const TOTAL_TIMEOUT = 45000
const BGM_SEARCH_TIMEOUT = 4500
const BGM_MAP_KEY = 'smx.danmaku.bangumiMap'
/** Bangumi 接口在国内网络容易被 DNS 污染/超时；失败后静默一段时间，别再让每部番都白等 */
let bgmOfflineUntil = 0

function readDandanAuth(): { appId: string; appKey: string } {
  let appId = ''
  let appKey = ''
  try {
    appId = (localStorage.getItem(DANDAN_APPID_STORE) ?? '').trim()
    appKey = (localStorage.getItem(DANDAN_APPKEY_STORE) ?? '').trim()
  } catch {
    /* 非浏览器/测试环境没有 localStorage 时用默认凭据 */
  }
  return {
    appId: appId || DEFAULT_DANDAN_APPID,
    appKey: appKey || DEFAULT_DANDAN_APPKEY
  }
}

/* ------------------------------------------------------------ SHA-256 / 签名 */

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** 纯 JS SHA-256 + Base64，避开老 WebView 没有 crypto.subtle 的问题 */
function sha256Base64(input: string): string {
  const data = new TextEncoder().encode(input)
  const bitLen = data.length * 8
  const paddedLen = ((data.length + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(paddedLen)
  buf.set(data)
  buf[data.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(paddedLen - 4, bitLen >>> 0)

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ])
  const w = new Uint32Array(64)
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h[0]!
    let b = h[1]!
    let c = h[2]!
    let d = h[3]!
    let e = h[4]!
    let f = h[5]!
    let g = h[6]!
    let hh = h[7]!
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h[0] = (h[0]! + a) >>> 0
    h[1] = (h[1]! + b) >>> 0
    h[2] = (h[2]! + c) >>> 0
    h[3] = (h[3]! + d) >>> 0
    h[4] = (h[4]! + e) >>> 0
    h[5] = (h[5]! + f) >>> 0
    h[6] = (h[6]! + g) >>> 0
    h[7] = (h[7]! + hh) >>> 0
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]!)
  let bin = ''
  for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]!)
  return btoa(bin)
}

/* ------------------------------------------------------------ 弹弹 play 请求 */

async function ddpOfficialGet<T>(apiPath: string, timeout: number): Promise<T> {
  const { appId, appKey } = readDandanAuth()
  const timestamp = Math.floor(Date.now() / 1000)
  const pathname = `/api${apiPath.split('?')[0]}`
  const signature = sha256Base64(`${appId}${timestamp}${pathname}${appKey}`)
  const data = await httpJson<T>(`${OFFICIAL_BASE}${apiPath}`, {
    timeout,
    retries: 0,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0',
      'X-Auth': '1',
      'X-AppId': appId,
      'X-Timestamp': String(timestamp),
      'X-Signature': signature
    }
  })
  if (data && typeof data === 'object' && (data as { success?: unknown }).success === false) {
    throw new Error(String((data as { errorMessage?: unknown }).errorMessage ?? '弹弹 play 返回失败'))
  }
  return data
}

async function ddpMirrorGet<T>(apiPath: string, timeout: number): Promise<T> {
  const data = await httpJson<T>(`${MIRROR}${encodeURIComponent(apiPath)}`, {
    timeout,
    retries: 0,
    headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
  })
  if (data && typeof data === 'object' && (data as { success?: unknown }).success === false) {
    throw new Error(String((data as { errorMessage?: unknown }).errorMessage ?? '弹弹 play 返回失败'))
  }
  return data
}

/** 普通接口：官方优先、镜像兜底（两边不合并） */
async function ddpGet<T>(apiPath: string, timeout = SEARCH_TIMEOUT): Promise<T> {
  let officialErr: unknown = null
  try {
    return await ddpOfficialGet<T>(apiPath, Math.min(timeout, 10000))
  } catch (err) {
    officialErr = err
  }
  try {
    return await ddpMirrorGet<T>(apiPath, Math.max(timeout, 8000))
  } catch (err) {
    throw new Error(
      (err as Error)?.message || (officialErr as Error)?.message || '弹弹 play 请求失败'
    )
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/* ------------------------------------------------------------ 标题 / 季数匹配 */

const CN_DIGIT: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9
}

function cnToNum(s: string): number {
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十' || s === '拾') return 10
  if (s.length === 1) return CN_DIGIT[s] ?? NaN
  const m = /^([一二三四五六七八九壹贰叁肆伍陆柒捌玖])?[十拾]([一二三四五六七八九壹贰叁肆伍陆柒捌玖])?$/.exec(s)
  if (m) {
    const tens = m[1] ? CN_DIGIT[m[1]] ?? NaN : 1
    const ones = m[2] ? CN_DIGIT[m[2]] ?? NaN : 0
    return tens * 10 + ones
  }
  return NaN
}

/** 去掉年份、清晰度、字幕组、【日番】、from bilibili 等修饰 */
function stripDecorations(raw: string): string {
  return String(raw ?? '')
    .replace(/from\s+\S+$/i, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/（[^）]*）|\([^)]*\)/g, ' ')
    .replace(/(?:^|[\s._\-])(?:19|20)\d{2}(?=$|[\s._\-年])/g, ' ')
    .replace(
      /[\s._\-]*(?:4k|8k|2160p|1080p|720p|480p|hd|bd|web[- ]?dl|hdr|bluray|蓝光|高清|超清|高码)(?:中字|中英双字|双语|国语|粤语)?/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim()
}

function normalTitle(raw: string): string {
  return stripDecorations(raw)
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
    .trim()
}

function year4(raw?: string): string {
  const m = /(?:19|20)\d{2}/.exec(String(raw ?? ''))
  return m ? m[0] : ''
}

function yearOfTitle(raw: string): string {
  const m = /(?:^|[^\d])((?:19|20)\d{2})(?:$|[^\d])/.exec(String(raw ?? ''))
  return m ? m[1]! : ''
}

const ROMAN_SEASON: Record<string, number> = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10
}

const UNICODE_ROMAN: Record<string, number> = {
  'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, 'Ⅴ': 5, 'Ⅵ': 6, 'Ⅶ': 7, 'Ⅷ': 8, 'Ⅸ': 9, 'Ⅹ': 10
}

function parseSeasonInfo(raw: string): { season: number | null; stem: string } {
  let text = stripDecorations(raw)
  let season: number | null = null

  let m = /第\s*([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+)\s*[季部期]/.exec(text)
  if (m) {
    const n = cnToNum(m[1]!)
    if (Number.isFinite(n)) {
      season = n
      text = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:season|season\s*no\.?)\s*0?(\d{1,2})/i.exec(text)
    if (m) {
      season = Number(m[1])
      text = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:^|[\s._\-])(\d{1,2})(?:st|nd|rd|th)(?=$|[\s._\-])/i.exec(text)
    if (m) {
      season = Number(m[1])
      text = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:^|[\s._\-])(?:s)\s*0?(\d{1,2})(?=$|[\s._\-])/i.exec(text)
    if (m) {
      season = Number(m[1])
      text = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    const attached = /([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])/u.exec(text)
    if (attached) {
      season = UNICODE_ROMAN[attached[1]!] ?? null
      if (season !== null) text = text.replace(attached[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:^|[\s._\-])(viii|vii|iii|ii|iv|vi|ix|v|x|i)(?=$|[\s._\-])/i.exec(text)
    if (m) {
      season = ROMAN_SEASON[m[1]!.toLowerCase()] ?? null
      if (season !== null) text = text.replace(m[0], ' ')
    }
  }
  return { season, stem: text.trim() }
}

function seasonNo(raw: string): number | null {
  return parseSeasonInfo(raw).season
}

/** 去掉季/部/期标记，用于比较基础片名 */
function stripSeasonMarkers(raw: string): string {
  return stripDecorations(raw)
    .replace(/第\s*[一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+\s*[季部期]/g, ' ')
    .replace(/season\s*(?:no\.?)?\s*0?\d{1,2}/gi, ' ')
    .replace(/\bseason\b/gi, ' ')
    .replace(/(?:^|[\s._\-])\d{1,2}(?:st|nd|rd|th)(?=$|[\s._\-])/gi, ' ')
    .replace(/(?:^|[\s._\-])s\s*0?\d{1,2}(?=$|[\s._\-])/gi, ' ')
    .replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]/gu, ' ')
    .replace(/(?:^|[\s._\-])(?:viii|vii|iii|ii|iv|vi|ix|v|x|i)(?=$|[\s._\-])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function titleMatches(target: string, candidate: string): boolean {
  const a = normalTitle(target)
  const b = normalTitle(candidate)
  if (!a || !b) return false
  const sa = seasonNo(target)
  const sb = seasonNo(candidate)
  if (sa !== null) {
    if (sb === null) {
      // 明确写「第一季」时，无季标条目默认就是第一季；第二季及以上不能接受无季标
      if (sa !== 1) return false
    } else if (sb !== sa) {
      return false
    }
  } else if (sb !== null && sb !== 1) {
    return false
  }
  if (a === b) return true
  const ba = normalTitle(stripSeasonMarkers(target))
  const bb = normalTitle(stripSeasonMarkers(candidate))
  return !!ba && ba === bb
}

/** 只有分类/标签明确是动漫才走 Bangumi 优先，不能仅凭“有 ID”或地区判断 */
export function looksLikeAnimeMedia(typeName?: string, classes?: string): boolean {
  const text = `${typeName ?? ''} ${classes ?? ''}`
  return /(动漫|动画|番剧|国漫|日漫|ova|oad)/i.test(text)
}

/* ------------------------------------------------------------ Bangumi → 弹弹 play 映射 */

interface BangumiSearchItem {
  id: number
  name?: string
  name_cn?: string
  date?: string
  air_date?: string
}

interface RawEpisode {
  episodeId: number
  episodeTitle?: string
  episodeNumber?: string | number
}

interface RawBangumi {
  animeId?: number
  animeTitle?: string
  name_cn?: string
  name?: string
  title?: string
  typeDescription?: string
  startDate?: string
  episodeCount?: number
  episodes?: RawEpisode[]
  searchKeyword?: string
}

interface AnimeHit {
  animeId: number
  animeTitle: string
  typeDescription?: string
  episodeCount?: number
  source?: string
}

interface RawSearchItem extends AnimeHit {
  name_cn?: string
  name?: string
  title?: string
  startDate?: string
  episodeCount?: number
}

interface BangumiMapEntry {
  name: string
  year?: string
  bangumiId: number
  bangumiTitle?: string
  dandanAnimeId?: number
  dandanAnimeTitle?: string
  dandanType?: string
  dandanEpisodeCount?: number
  at: number
}

const bgmSearchCache = new Map<string, BangumiSearchItem[]>()
const bgmMaps = new Map<string, BangumiMapEntry>()
let bgmMapsLoaded = false

function bgmMapKey(name: string, year?: string): string {
  return `${normalTitle(name)}|${year4(year)}`
}

function loadBgmMaps(): void {
  if (bgmMapsLoaded) return
  bgmMapsLoaded = true
  try {
    const raw = localStorage.getItem(BGM_MAP_KEY)
    if (!raw) return
    const data = JSON.parse(raw) as { items?: BangumiMapEntry[] }
    for (const e of data?.items ?? []) {
      if (e && e.bangumiId) bgmMaps.set(bgmMapKey(e.name, e.year), e)
    }
  } catch {
    /* 首次运行或缓存损坏时按空表处理 */
  }
}

function saveBgmMaps(): void {
  try {
    if (bgmMaps.size > 300) {
      const list = [...bgmMaps.values()].sort((a, b) => a.at - b.at)
      for (const e of list.slice(0, list.length - 300)) bgmMaps.delete(bgmMapKey(e.name, e.year))
    }
    localStorage.setItem(BGM_MAP_KEY, JSON.stringify({ items: [...bgmMaps.values()] }))
  } catch {
    /* 写不进去不影响本次播放，只是下次需要重新查 */
  }
}

function findBangumiMap(name: string, year?: string): BangumiMapEntry | undefined {
  loadBgmMaps()
  const target = normalTitle(name)
  const y = year4(year)
  for (const e of bgmMaps.values()) {
    const names = [e.name, e.bangumiTitle ?? ''].map(normalTitle).filter(Boolean)
    if (!names.includes(target)) continue
    if ((y || '') !== (year4(e.year) || '')) continue
    return e
  }
  return undefined
}

function titleFromRaw(item: RawSearchItem | RawBangumi): string {
  const direct = item.animeTitle || item.name_cn || item.name || item.title
  return String(direct ?? '')
}

async function searchBangumi(keyword: string): Promise<BangumiSearchItem[]> {
  const key = keyword.trim()
  if (!key) return []
  const hit = bgmSearchCache.get(key)
  if (hit) return hit
  if (Date.now() < bgmOfflineUntil) return []
  let list: BangumiSearchItem[] = []
  let ok = false
  try {
    const data = await httpPostJson<{ data?: BangumiSearchItem[] }>(
      'https://api.bgm.tv/v0/search/subjects?limit=10&offset=0',
      { keyword: key, sort: 'heat', filter: { type: [2], nsfw: false } },
      {
        timeout: BGM_SEARCH_TIMEOUT,
        retries: 0,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': BGM_UA
        }
      }
    )
    list = Array.isArray(data?.data) ? data.data : []
    ok = true
  } catch {
    try {
      const data = await httpJson<{ list?: BangumiSearchItem[] }>(
        `https://api.bgm.tv/search/subject/${encodeURIComponent(key)}?type=2&responseGroup=small`,
        {
          timeout: Math.min(BGM_SEARCH_TIMEOUT, 3500),
          retries: 0,
          headers: { 'User-Agent': BGM_UA, Accept: 'application/json' }
        }
      )
      list = Array.isArray(data?.list) ? data.list : []
      ok = true
    } catch {
      list = []
    }
  }
  if (!ok) {
    // 国内直连常被污染到超时：5 分钟内不再重试 Bangumi，避免每部番都卡 4 秒多
    bgmOfflineUntil = Date.now() + 5 * 60 * 1000
    return []
  }
  if (bgmSearchCache.size > 80) bgmSearchCache.clear()
  bgmSearchCache.set(key, list)
  return list
}

function itemYearOf(x: BangumiSearchItem): string {
  return year4(x.date ?? x.air_date)
}

function pickBangumiSubject(
  keyword: string,
  list: BangumiSearchItem[],
  year?: string
): BangumiSearchItem | undefined {
  if (!list.length) return undefined
  const target = keyword.trim()
  const targetSeason = seasonNo(target)
  const targetYear = year4(year) || yearOfTitle(target)
  const fullName = (x: BangumiSearchItem): string => `${x.name_cn ?? ''} ${x.name ?? ''}`

  if (targetSeason !== null) {
    const seasonal = list.filter((x) => {
      const sn = seasonNo(fullName(x))
      return sn === targetSeason || (targetSeason === 1 && sn === null)
    })
    if (seasonal.length) {
      const byYear = targetYear
        ? seasonal.filter((x) => {
            const y = itemYearOf(x)
            return !y || Math.abs(Number(y) - Number(targetYear)) <= 1
          })
        : seasonal
      if (!byYear.length) return undefined
      const targetN = normalTitle(target)
      const exactMatches = byYear.filter(
        (x) => normalTitle(x.name_cn ?? '') === targetN || normalTitle(x.name ?? '') === targetN
      )
      const exact =
        (targetYear ? exactMatches.find((x) => itemYearOf(x) === targetYear) : undefined) ??
        exactMatches[0]
      if (exact) return exact
      const partial = byYear
        .filter(
          (x) => titleMatches(target, x.name_cn ?? '') || titleMatches(target, x.name ?? '')
        )
        .sort((a, b) => {
          const na = normalTitle(a.name_cn || a.name || '')
          const nb = normalTitle(b.name_cn || b.name || '')
          return Math.abs(na.length - targetN.length) - Math.abs(nb.length - targetN.length)
        })
      return partial[0] ?? undefined
    }

    /*
     * 采集站写「鬼灭之刃 第二季」、Bangumi 按副标题「鬼灭之刃 游郭篇」收录时，
     * 用「基础片名一致 + 播出年份一致」兜底；没有年份不硬猜，避免把第一季误映射到第二季。
     */
    const base = normalTitle(stripSeasonMarkers(target))
    if (base.length < 2 || !targetYear) return undefined
    const fallback = list.filter((x) => {
      const full = fullName(x)
      const sn = seasonNo(full)
      if (sn !== null && sn !== targetSeason) return false
      if (itemYearOf(x) !== targetYear) return false
      return [x.name_cn ?? '', x.name ?? ''].some((n) => {
        const nb = normalTitle(stripSeasonMarkers(n))
        return nb.length > 0 && nb.startsWith(base)
      })
    })
    if (!fallback.length) return undefined
    fallback.sort((a, b) => {
      const da = Math.abs(normalTitle(a.name_cn || a.name || '').length - base.length)
      const db = Math.abs(normalTitle(b.name_cn || b.name || '').length - base.length)
      return da - db
    })
    return fallback[0]
  }

  const firstPool = list.filter((x) => {
    const sn = seasonNo(fullName(x))
    return sn === null || sn === 1
  })
  if (!firstPool.length) return undefined
  const pool = targetYear
    ? firstPool.filter((x) => {
        const y = itemYearOf(x)
        return !y || Math.abs(Number(y) - Number(targetYear)) <= 1
      })
    : firstPool
  if (!pool.length) return undefined

  const targetN = normalTitle(target)
  const exactMatches = pool.filter(
    (x) => normalTitle(x.name_cn ?? '') === targetN || normalTitle(x.name ?? '') === targetN
  )
  const exact =
    (targetYear ? exactMatches.find((x) => itemYearOf(x) === targetYear) : undefined) ??
    exactMatches[0]
  if (exact) return exact
  const partial = pool
    .filter((x) => titleMatches(target, x.name_cn ?? '') || titleMatches(target, x.name ?? ''))
    .sort((a, b) => {
      const na = normalTitle(a.name_cn || a.name || '')
      const nb = normalTitle(b.name_cn || b.name || '')
      return Math.abs(na.length - targetN.length) - Math.abs(nb.length - targetN.length)
    })
  return partial[0] ?? undefined
}

async function mapBangumiToDanDan(bangumiId: number): Promise<AnimeHit | null> {
  const detail = await ddpGet<{ bangumi?: RawBangumi }>(
    `/v2/bangumi/bgmtv/${bangumiId}`,
    DETAIL_TIMEOUT
  )
  const b = detail.bangumi
  const animeId = Number(b?.animeId ?? 0)
  if (!b || !animeId) return null
  return {
    animeId,
    animeTitle: b.animeTitle || titleFromRaw(b),
    typeDescription: b.typeDescription ?? 'TV动画',
    episodeCount: b.episodeCount ?? b.episodes?.length ?? 0,
    source: 'dandan'
  }
}

/**
 * 动漫优先链路：缓存 / Bangumi 搜索 → 弹弹 play /v2/bangumi/bgmtv/{id} 映射 animeId。
 * 映射结果落盘缓存（localStorage），失败时也保留 bangumiId，下次只补映射。
 */
async function resolveAnimeDanDan(
  title: string,
  options?: DanmakuFetchOptions
): Promise<{ hit: AnimeHit; bangumiId: number } | null> {
  const year = year4(options?.year) || yearOfTitle(title)
  const alias = String(options?.alias ?? '').trim()
  const cached = findBangumiMap(title, year)
  if (cached?.dandanAnimeId) {
    return {
      hit: {
        animeId: cached.dandanAnimeId,
        animeTitle: cached.dandanAnimeTitle ?? cached.bangumiTitle ?? title,
        typeDescription: cached.dandanType ?? 'TV动画',
        episodeCount: cached.dandanEpisodeCount ?? 0,
        source: 'dandan'
      },
      bangumiId: cached.bangumiId
    }
  }

  let bangumiId = Number(options?.bangumiId ?? 0) || cached?.bangumiId || 0
  let bangumiTitle = cached?.bangumiTitle ?? ''
  if (!bangumiId) {
    try {
      const cleanedTitle = stripDecorations(title) || title
      const baseTitle = stripSeasonMarkers(cleanedTitle).trim()
      const searchKeyword = baseTitle || cleanedTitle
      const list = await searchBangumi(searchKeyword)
      let sub = pickBangumiSubject(title, list, year)
      if (!sub && alias) {
        const aliasClean = stripDecorations(alias) || alias
        const aliasBase = stripSeasonMarkers(aliasClean).trim() || aliasClean
        if (aliasBase !== searchKeyword) {
          const aliasList = await searchBangumi(aliasBase)
          sub = pickBangumiSubject(alias, aliasList, year)
        }
      }
      /*
       * 译名完全对不上时（如「谭雅战记 第二季」vs Bangumi「幼女战记 Ⅱ」）：
       * 仅在「季数明确 + 年份明确 + 同季同年只有一个候选」时兜底，宁可不匹配也不误配。
       */
      if (!sub && year && seasonNo(title) !== null) {
        const wantSeason = seasonNo(title)!
        const unique = list.filter((x) => {
          const full = `${x.name_cn ?? ''} ${x.name ?? ''}`
          const sn = seasonNo(full)
          if (sn !== null && sn !== wantSeason) return false
          return itemYearOf(x) === year
        })
        if (unique.length === 1) sub = unique[0]
      }
      if (sub?.id) {
        bangumiId = sub.id
        bangumiTitle = sub.name_cn || sub.name || ''
      }
    } catch {
      /* Bangumi 搜索不可用时继续退回弹弹 play 标题搜索 */
    }
  }
  if (!bangumiId) return null

  const entryBase: BangumiMapEntry = {
    name: title,
    year: year || undefined,
    bangumiId,
    bangumiTitle,
    at: Date.now()
  }
  try {
    const hit = await mapBangumiToDanDan(bangumiId)
    if (hit) {
      const entry: BangumiMapEntry = {
        ...entryBase,
        dandanAnimeId: hit.animeId,
        dandanAnimeTitle: hit.animeTitle,
        dandanType: hit.typeDescription,
        dandanEpisodeCount: hit.episodeCount
      }
      bgmMaps.set(bgmMapKey(title, year), entry)
      saveBgmMaps()
      return { hit, bangumiId }
    }
  } catch {
    /* 映射接口偶尔网络抖动：保留 Bangumi ID，退回标题搜索，下次再补映射 */
  }
  if (!bgmMaps.has(bgmMapKey(title, year))) {
    bgmMaps.set(bgmMapKey(title, year), entryBase)
    saveBgmMaps()
  }
  return null
}

/* ------------------------------------------------------------ 响应解析 / 详情 */

interface RawComment {
  p?: string
  m?: string
  t?: number
}

function toHex(color: string | undefined): string {
  const n = Number(color ?? 16777215)
  if (!Number.isFinite(n) || n === 16777215) return ''
  return `#${n.toString(16).padStart(6, '0')}`
}

function toItem(raw: RawComment): DanmakuItem | null {
  const text = String(raw.m ?? '').trim()
  if (!text) return null
  const parts = String(raw.p ?? '').split(',')
  const time = Number(raw.t ?? parts[0] ?? 0)
  if (!Number.isFinite(time) || time < 0) return null
  const mode = Number(parts[1] ?? 1) || 1
  return { time, text, color: toHex(parts[2]), mode, src: 'dandan' }
}

function episodeNo(epLabel: string, epIndex: number): number {
  return Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
}

function matchEpisode(eps: RawEpisode[], epLabel: string, epIndex: number): RawEpisode | null {
  if (!eps.length) return null
  const epNo = episodeNo(epLabel, epIndex)
  const numeric = eps.filter((e) => /^\d+$/.test(String(e.episodeNumber ?? '').trim()))
  const byNo = numeric.find((e) => Number(e.episodeNumber) === epNo)
  if (byNo) return byNo
  const byTitle = eps.find((e) => new RegExp(`第\\s*${epNo}\\s*[话話集]`).test(String(e.episodeTitle ?? '')))
  if (byTitle) return byTitle
  // 之前回退到 list 的索引可能撞上 S1/C1 特典集，先在正片里按索引兜底
  return numeric[epIndex] ?? eps[epIndex] ?? eps[0] ?? null
}

async function searchRaw(keyword: string): Promise<RawSearchItem[]> {
  const data = await ddpGet<{ animes?: RawSearchItem[] }>(
    `/v2/search/anime?keyword=${encodeURIComponent(keyword)}`,
    SEARCH_TIMEOUT
  )
  return Array.isArray(data.animes) ? data.animes : []
}

async function getDetail(animeId: number): Promise<RawBangumi> {
  const data = await ddpGet<{ bangumi?: RawBangumi }>(`/v2/bangumi/${animeId}`, DETAIL_TIMEOUT)
  if (!data.bangumi) throw new Error('弹弹 play 没有返回番剧详情')
  return data.bangumi
}

function pickBestDanDan(
  title: string,
  list: RawSearchItem[],
  year?: string
): RawSearchItem | undefined {
  if (!list.length) return undefined
  const targetSeason = seasonNo(title)
  const targetYear = year4(year) || yearOfTitle(title)
  const items = list
    .map((item) => ({
      item,
      name: titleFromRaw(item),
      season: seasonNo(titleFromRaw(item)),
      y: year4(item.startDate)
    }))
    .filter((x) => Boolean(x.name))
  let pool =
    targetSeason !== null
      ? items.filter(
          (x) => x.season === targetSeason || (targetSeason === 1 && x.season === null)
        )
      : items.filter((x) => x.season === null || x.season === 1)
  if (!pool.length) return undefined
  if (targetYear) {
    const byYear = pool.filter((x) => !x.y || Math.abs(Number(x.y) - Number(targetYear)) <= 1)
    if (byYear.length) pool = byYear
    else if (pool.some((x) => x.y)) return undefined
  }
  const targetN = normalTitle(title)
  const exact = pool.find((x) => normalTitle(x.name) === targetN)
  if (exact) return exact.item
  const partial = pool
    .filter((x) => titleMatches(title, x.name))
    .sort(
      (a, b) =>
        Math.abs(normalTitle(a.name).length - targetN.length) -
        Math.abs(normalTitle(b.name).length - targetN.length)
    )
  return partial[0]?.item
}

function isCompilationTitle(name: string): boolean {
  return /(特别编集版|特別编集版|总集篇|总集编|合集|剧场版|电影版|recap)/i.test(name)
}

/**
 * 弹弹 play 没有 Bangumi 映射时的本地兜底（TV 直连国内网络常打不开 api.bgm.tv）：
 * - 候选写明了同季（如「幼女战记Ⅱ」）时，允许片名译名不同，但必须同季且年份一致/同季唯一
 * - 采集站写「鬼灭之刃 第二季」、弹弹 play 按副标题「游郭篇」收录时，要求基础片名前缀一致 + 年份完全一致
 * 有年份冲突就放弃，宁可不匹配也不串季。
 */
function pickFuzzyBySeason(
  title: string,
  list: RawSearchItem[],
  year?: string
): RawSearchItem | undefined {
  const targetSeason = seasonNo(title)
  if (targetSeason === null || !list.length) return undefined
  const targetYear = year4(year) || yearOfTitle(title)
  const targetBase = normalTitle(stripSeasonMarkers(title))
  const items = list
    .map((item) => {
      const name = titleFromRaw(item)
      return {
        item,
        name,
        base: normalTitle(stripSeasonMarkers(name)),
        season: seasonNo(name),
        y: year4(item.startDate),
        ep: Number(item.episodeCount ?? 0) || 0
      }
    })
    .filter((x) => x.name && !isCompilationTitle(x.name) && Number(x.item.animeId) > 0)

  const sameSeason = items.filter(
    (x) => x.season === targetSeason || (targetSeason === 1 && x.season === null)
  )
  if (sameSeason.length) {
    if (targetYear) {
      const byYear = sameSeason.filter((x) => x.y === targetYear)
      return byYear.length === 1 ? byYear[0]!.item : undefined
    }
    return sameSeason.length === 1 ? sameSeason[0]!.item : undefined
  }

  if (!targetYear || targetBase.length < 2) return undefined
  const pref = items.filter(
    (x) =>
      x.season === null &&
      x.y === targetYear &&
      x.base.startsWith(targetBase) &&
      x.base.length > targetBase.length
  )
  if (!pref.length) return undefined
  // 同一年同一基础片名可能有多部（无限列车篇/游郭篇/单集总集）：正片集数最多者优先
  pref.sort((a, b) => b.ep - a.ep || a.base.length - b.base.length)
  return pref[0]?.item
}

function buildTitleKeywords(title: string, alias?: string): string[] {
  const out: string[] = []
  const add = (v: string): void => {
    const t = String(v ?? '').trim()
    if (t && t.length <= 80 && !out.includes(t)) out.push(t)
  }
  const cleaned = stripDecorations(title) || title
  const base = stripSeasonMarkers(cleaned).trim() || cleaned
  add(title)
  add(cleaned)
  add(base)
  const aliasRaw = String(alias ?? '').trim()
  if (aliasRaw) {
    const cleanedAlias = stripDecorations(aliasRaw) || aliasRaw
    for (const part of [cleanedAlias, ...cleanedAlias.split(/[\/|｜:：]/).map((x) => x.trim())]) {
      if (!part) continue
      add(part)
      add(stripSeasonMarkers(part).trim())
    }
  }
  return out.slice(0, 8)
}

async function findDandanByTitle(
  title: string,
  year: string,
  alias?: string
): Promise<{ animeId: number; animeTitle: string } | null> {
  const keywords = buildTitleKeywords(title, alias)
  for (const kw of keywords) {
    const list = await searchRaw(kw)
    if (!list.length) continue
    const best = pickBestDanDan(title, list, year) ?? pickFuzzyBySeason(title, list, year)
    if (best && Number(best.animeId) > 0) {
      return { animeId: Number(best.animeId), animeTitle: titleFromRaw(best) || title }
    }
  }
  return null
}

/** 评论：官方签名接口优先；只有官方失败或这一集确实为空时才用镜像兜底，不合并两边 */
async function loadComments(episodeId: number): Promise<DanmakuItem[]> {
  const apiPath = `/v2/comment/${episodeId}?from=0&withRelated=true&chConvert=1`
  const parse = (raw: RawComment[] | undefined): DanmakuItem[] =>
    (raw ?? [])
      .map(toItem)
      .filter((c): c is DanmakuItem => Boolean(c))
      .sort((a, b) => a.time - b.time)

  try {
    const data = await ddpOfficialGet<{ comments?: RawComment[] }>(
      apiPath,
      OFFICIAL_COMMENT_TIMEOUT
    )
    const list = parse(data.comments)
    if (list.length) return list
  } catch {
    /* 官方不通或签名被拒时走镜像兜底 */
  }
  try {
    const data = await ddpMirrorGet<{ comments?: RawComment[] }>(
      apiPath,
      MIRROR_COMMENT_TIMEOUT
    )
    return parse(data.comments)
  } catch (err) {
    throw new Error(`弹弹 play 没响应：${(err as Error).message}`)
  }
}

async function resultFromDetail(
  raw: RawBangumi,
  animeTitle: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  const eps = raw.episodes ?? []
  if (!eps.length) {
    return { ok: false, count: 0, comments: [], error: '弹弹 play 这个条目下面没有剧集' }
  }
  const ep = matchEpisode(eps, epLabel, epIndex)
  if (!ep) {
    return { ok: false, count: 0, comments: [], error: '弹弹 play 没找到对应集数' }
  }
  const list = await loadComments(ep.episodeId)
  if (!list.length) {
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `弹弹 play 第 ${episodeNo(epLabel, epIndex)} 集还没有弹幕`
    }
  }
  return {
    ok: true,
    count: list.length,
    comments: list,
    episodeTitle: ep.episodeTitle,
    animeTitle: animeTitle || titleFromRaw(raw),
    source: 'dandan',
    sources: ['dandan']
  }
}

/* ------------------------------------------------------------ 对外能力 */

/** 手动搜索弹幕：弹弹 play 直搜；没有结果时用 Bangumi 映射补候选 */
export async function searchDandanHits(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const out: DanmakuHit[] = []
  const seen = new Set<number>()
  try {
    const list = await searchRaw(kw)
    for (const item of list) {
      if (!item || typeof item.animeId !== 'number' || seen.has(item.animeId)) continue
      const title = titleFromRaw(item)
      if (!title) continue
      seen.add(item.animeId)
      out.push({
        animeId: item.animeId,
        animeTitle: title,
        typeDescription: item.typeDescription,
        episodeCount: item.episodeCount,
        source: 'dandan',
        provider: 'dandan'
      })
    }
  } catch {
    /* 直搜失败时走 Bangumi 映射 */
  }
  if (out.length) return out
  try {
    const mapped = await resolveAnimeDanDan(kw, {})
    if (mapped) {
      out.push({
        animeId: mapped.hit.animeId,
        animeTitle: mapped.hit.animeTitle,
        typeDescription: mapped.hit.typeDescription,
        episodeCount: mapped.hit.episodeCount,
        source: 'dandan',
        provider: 'dandan'
      })
    }
  } catch {
    /* 两个来源都失败就返回空列表，让界面提示没搜到 */
  }
  return out
}

/** 从指定弹弹 play 条目取某一集弹幕（手动选择 / 已保存手动映射复用） */
export async function fetchDandanFromAnime(
  animeId: number,
  epLabel: string,
  epIndex: number,
  fallbackTitle?: string
): Promise<DanmakuResult> {
  try {
    const raw = await getDetail(animeId)
    const title = raw.animeTitle || titleFromRaw(raw) || fallbackTitle || ''
    return await resultFromDetail(raw, title, epLabel, epIndex)
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹 play 没响应：${(err as Error).message}` }
  }
}

/** 按片名自动匹配弹弹 play 条目并取某一集弹幕 */
export async function fetchDandanByTitle(
  name: string,
  epLabel: string,
  epIndex: number,
  options?: DanmakuFetchOptions
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹弹 play 弹幕' }
  const year = year4(options?.year) || yearOfTitle(title)
  const opts: DanmakuFetchOptions = { ...options, year }
  try {
    return await withTimeout(
      (async () => {
        let directErr = ''
        let picked: { animeId: number; animeTitle: string } | null = null
        const isAnime = looksLikeAnimeMedia(options?.typeName, options?.classes)
        const alias = String(options?.alias ?? '').trim() || undefined

        const mapP = (): Promise<{ animeId: number; animeTitle: string } | null> =>
          resolveAnimeDanDan(title, opts)
            .then((m) => (m ? { animeId: m.hit.animeId, animeTitle: m.hit.animeTitle } : null))
            .catch(() => null)

        const directP: Promise<{ animeId: number; animeTitle: string } | null> = findDandanByTitle(
          title,
          year,
          alias
        ).catch((err) => {
          directErr = (err as Error).message || ''
          return null
        })

        if (isAnime) {
          /*
           * 动漫优先链路：Bangumi ID / 缓存 → bgmtv 映射，与弹弹 play 多关键词直搜并行：
           * - Bangumi 缓存命中时立即采用映射结果
           * - 国内网络打不开 api.bgm.tv 时，直搜（原标题/去修饰/去季标/别名）先给出结果，不白等
           * - 两边的结果都只返回一个条目，交给下面的评论接口，绝不合并弹幕来源
           */
          const mappedP = mapP()
          picked = await new Promise<{ animeId: number; animeTitle: string } | null>((resolve) => {
            let left = 2
            let settled = false
            const done = (v: { animeId: number; animeTitle: string } | null): void => {
              if (settled) return
              if (v && Number(v.animeId) > 0) {
                settled = true
                resolve(v)
              } else if (--left === 0) {
                settled = true
                resolve(null)
              }
            }
            mappedP.then(done)
            directP.then(done)
          })
        } else {
          picked = await directP
          if (!picked) {
            // 直搜没命中：用 Bangumi 搜索映射做最后兜底（非动漫也可能命中动画电影）
            picked = await mapP()
          }
        }

        if (!picked) {
          return {
            ok: false,
            count: 0,
            comments: [],
            error: directErr || '弹弹 play 没找到这部，Bangumi 映射也没命中'
          }
        }

        const { animeId, animeTitle } = picked
        const raw = await getDetail(animeId)
        return await resultFromDetail(
          raw,
          animeTitle || raw.animeTitle || titleFromRaw(raw) || title,
          epLabel,
          epIndex
        )
      })(),
      TOTAL_TIMEOUT,
      '弹弹 play 请求超时'
    )
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹 play 没响应：${(err as Error).message}` }
  }
}