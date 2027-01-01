import type { Episode, NasEntry, PlayLine, Vod, VodDetail } from '@shared/types'
import { JsonFile } from './store'
import { httpJson, httpPostJson, httpRequestText } from './http'

export type NasType = 'jellyfin' | 'emby' | 'plex' | 'webdav'

export interface NasConfig {
  type: NasType
  url: string
  username: string
  password: string
  /** 可直接填 API Key / Token；Jellyfin/Emby 也可用账号密码自动换 token */
  token: string
}

const DEFAULT: NasConfig = { type: 'jellyfin', url: '', username: '', password: '', token: '' }
export const nasStore = new JsonFile<NasConfig>('nas.json', DEFAULT)

const tokenCache = new Map<string, { token: string; userId: string; apiKey: boolean }>()

export async function bootNas(): Promise<void> {
  await nasStore.load(DEFAULT)
  nasStore.set({ ...DEFAULT, ...nasStore.get() })
}

export function getNasConfig(): NasConfig {
  return nasStore.get()
}

export async function setNasConfig(patch: Partial<NasConfig>): Promise<NasConfig> {
  const next = { ...nasStore.get(), ...patch }
  nasStore.set(next)
  await nasStore.flush()
  tokenCache.clear()
  return next
}

function normBase(url: string): string {
  return String(url || '').trim().replace(/\/+$/, '')
}

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let raw = ''
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]!)
  return btoa(raw)
}

function basic(cfg: NasConfig): Record<string, string> {
  if (!cfg.username && !cfg.password) return {}
  return { Authorization: `Basic ${b64(`${cfg.username}:${cfg.password}`)}` }
}

async function ensureJellyfin(cfg: NasConfig): Promise<{ token: string; userId: string; apiKey: boolean }> {
  const base = normBase(cfg.url)
  const key = `${base}|${cfg.username}|${cfg.token}`
  const hit = tokenCache.get(key)
  if (hit) return hit
  const given = cfg.token.trim()
  if (given) {
    // 既可能是 API Key，也可能是登录后的 AccessToken；先试 /Users 拿用户 id
    try {
      const users = await httpJson<any[]>(`${base}/Users`, {
        headers: { 'X-Emby-Token': given, Accept: 'application/json' },
        timeout: 12000
      })
      const uid = Array.isArray(users) ? String(users[0]?.Id ?? '') : ''
      if (uid) {
        const out = { token: given, userId: uid, apiKey: true }
        tokenCache.set(key, out)
        return out
      }
    } catch {
      /* 可能不是 API Key，继续走账号密码 */
    }
  }
  if (cfg.username && cfg.password) {
    const authHeader = `MediaBrowser Client="MovieSMX", Device="Android", DeviceId="moviesmx-unified", Version="1.0"${given ? `, Token="${given}"` : ''}`
    const res = await httpPostJson<any>(
      `${base}/Users/AuthenticateByName`,
      { Username: cfg.username, Pw: cfg.password },
      {
        timeout: 15000,
        headers: { 'X-Emby-Authorization': authHeader, Accept: 'application/json' }
      }
    )
    const token = String(res?.AccessToken ?? '')
    const userId = String(res?.User?.Id ?? '')
    if (!token || !userId) throw new Error('登录失败：没有拿到 AccessToken')
    const out = { token, userId, apiKey: false }
    tokenCache.set(key, out)
    return out
  }
  throw new Error('请填写 API Key（或账号密码）')
}

async function testNas(cfg: NasConfig): Promise<{ ok: boolean; message: string }> {
  const base = normBase(cfg.url)
  if (!base) return { ok: false, message: '请先填写服务器地址' }
  try {
    if (cfg.type === 'jellyfin' || cfg.type === 'emby') {
      const info = await ensureJellyfin(cfg)
      const name = cfg.type === 'jellyfin' ? 'Jellyfin' : 'Emby'
      return { ok: true, message: `连接成功：${name} 用户 ${info.userId}` }
    }
    if (cfg.type === 'plex') {
      const token = cfg.token.trim()
      if (!token) return { ok: false, message: '请填写 Plex Token' }
      const r = await httpRequestText(`${base}/library/sections?X-Plex-Token=${encodeURIComponent(token)}`, 'GET', {
        timeout: 12000,
        headers: { Accept: 'application/xml' }
      })
      if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
      const doc = new DOMParser().parseFromString(r.text, 'text/xml')
      return { ok: true, message: `连接成功：${doc.querySelectorAll('Directory').length} 个媒体库` }
    }
    // WebDAV
    const r = await httpRequestText(base + '/', 'PROPFIND', {
      timeout: 12000,
      headers: { Depth: '1', ...basic(cfg) },
      body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>`
    })
    if (r.status === 401 || r.status === 403) throw new Error('账号或密码不对')
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return { ok: true, message: 'WebDAV 连接成功' }
  } catch (e) {
    return { ok: false, message: (e as Error)?.message || '连接失败' }
  }
}

const EMBY_PLAYABLE = new Set(['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer'])

function embyHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    'X-Emby-Authorization': 'MediaBrowser Client="MovieSMX", Device="Android", DeviceId="moviesmx-tv", Version="1.0"',
    Accept: 'application/json'
  }
  if (token) h['X-Emby-Token'] = token
  return h
}

function embyImageUrl(base: string, token: string, id: string, tag?: string): string | undefined {
  if (!id || !tag) return undefined
  return `${base}/Items/${encodeURIComponent(id)}/Images/Primary?maxHeight=420&quality=90&tag=${encodeURIComponent(tag)}&api_key=${encodeURIComponent(token)}`
}

function embyPic(base: string, token: string, it: any): string | undefined {
  const id = String(it?.Id || '')
  const seriesId = String(it?.SeriesId || '')
  const seriesTag = String(it?.SeriesPrimaryImageTag || '')
  if (seriesId && seriesTag) return embyImageUrl(base, token, seriesId, seriesTag)
  const tag = String(it?.ImageTags?.Primary || it?.PrimaryImageTag || '')
  return embyImageUrl(base, token, id, tag)
}

function embyEpCode(it: any): string {
  const s = Number(it?.ParentIndexNumber)
  const e = Number(it?.IndexNumber)
  const parts: string[] = []
  if (Number.isFinite(s) && s > 0) parts.push(`S${String(s).padStart(2, '0')}`)
  if (Number.isFinite(e) && e > 0) parts.push(`E${String(e).padStart(2, '0')}`)
  return parts.join('')
}

function embyEntry(base: string, token: string, it: any): NasEntry {
  const id = String(it?.Id || '')
  const type = String(it?.Type || '')
  const playable = EMBY_PLAYABLE.has(type)
  const year = it?.ProductionYear ? String(it.ProductionYear) : ''
  const epCode = type === 'Episode' ? embyEpCode(it) : ''
  const genres = Array.isArray(it?.Genres) ? it.Genres.slice(0, 2).join(' / ') : ''
  const sub = epCode || [year, genres].filter(Boolean).join(' · ')
  const entry: NasEntry = {
    name: String(it?.Name || '未命名'),
    path: id,
    isDir: !playable,
    kind: type,
    sub: sub || undefined,
    pic: embyPic(base, token, it),
    overview: it?.Overview ? String(it.Overview) : undefined,
    rating: Number(it?.CommunityRating) || undefined
  }
  if (playable && id) {
    entry.playUrl = `${base}/Videos/${encodeURIComponent(id)}/stream?static=true&MediaSourceId=${encodeURIComponent(id)}&api_key=${encodeURIComponent(token)}`
  }
  return entry
}

async function listJellyfin(cfg: NasConfig, parentId: string): Promise<NasEntry[]> {
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg.url)
  const uid = encodeURIComponent(info.userId)
  if (!parentId) {
    try {
      const views = await httpJson<any>(`${base}/Users/${uid}/Views`, {
        timeout: 15000,
        headers: embyHeaders(info.token)
      })
      const arr: any[] = Array.isArray(views?.Items) ? views.Items : []
      if (arr.length) {
        return arr.map((it) => ({
          name: String(it?.Name || '媒体库'),
          path: String(it?.Id || ''),
          isDir: true,
          kind: String(it?.Type || 'CollectionFolder'),
          pic: embyPic(base, info.token, it)
        }))
      }
    } catch {
      /* 个别老版本不支持 /Views，退回普通 Items 查询 */
    }
  }
  const q = new URLSearchParams({
    Recursive: 'false',
    IncludeItemTypes: 'Movie,Series,Season,Episode,BoxSet,Folder,Video,MusicVideo',
    Fields: 'ProductionYear,Genres,Overview,PrimaryImageAspectRatio,SeriesPrimaryImageTag,CommunityRating',
    SortBy: 'SortName',
    SortOrder: 'Ascending',
    Limit: '300'
  })
  if (parentId) q.set('ParentId', parentId)
  else q.delete('ParentId')
  const data = await httpJson<any>(`${base}/Users/${uid}/Items?${q.toString()}`, {
    timeout: 15000,
    headers: embyHeaders(info.token)
  })
  const arr: any[] = Array.isArray(data?.Items) ? data.Items : []
  return arr.map((it) => embyEntry(base, info.token, it))
}

function xmlEntries(xml: string): Element[] {
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    return Array.from(doc.getElementsByTagName('*'))
  } catch {
    return []
  }
}


async function listPlex(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  const base = normBase(cfg.url)
  const token = cfg.token.trim()
  if (!token) throw new Error('请填写 Plex Token')
  const q = `X-Plex-Token=${encodeURIComponent(token)}`
  if (!path) {
    const r = await httpRequestText(`${base}/library/sections?${q}`, 'GET', { timeout: 12000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    const els = xmlEntries(r.text).filter((e) => (e.localName || e.tagName) === 'Directory')
    return els.map((e) => ({
      name: String(e.getAttribute('title') || '媒体库'),
      path: `sec:${e.getAttribute('key') || ''}`,
      isDir: true
    }))
  }
  if (path.startsWith('sec:')) {
    const key = path.slice(4)
    const r = await httpRequestText(`${base}/library/sections/${encodeURIComponent(key)}/all?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return plexListFromEls(xmlEntries(r.text))
  }
  if (path.startsWith('kids:')) {
    const id = path.slice(5)
    const r = await httpRequestText(`${base}/library/metadata/${encodeURIComponent(id)}/children?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return plexListFromEls(xmlEntries(r.text), id)
  }
  if (path.startsWith('item:')) {
    const id = path.slice(5)
    const r = await httpRequestText(`${base}/library/metadata/${encodeURIComponent(id)}?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    const parts = xmlEntries(r.text).filter((e) => (e.localName || e.tagName) === 'Part')
    const title = xmlEntries(r.text).find((e) => ['Video', 'Directory'].includes(e.localName || e.tagName))?.getAttribute('title') || '播放'
    return parts
      .map((p, i) => {
        const pk = p.getAttribute('key') || ''
        if (!pk) return null
        return {
          name: parts.length > 1 ? `${title} · 播放源 ${i + 1}` : title,
          path: '',
          isDir: false,
          size: Number(p.getAttribute('size') ?? 0) || undefined,
          playUrl: `${base}${pk}?download=1&${q}`
        } as NasEntry
      })
      .filter(Boolean) as NasEntry[]
  }
  return []
}

function plexListFromEls(els: Element[], parentId = ''): NasEntry[] {
  const seen = new Set<string>()
  const out: NasEntry[] = []
  for (const e of els) {
    const tag = e.localName || e.tagName
    if (tag !== 'Video' && tag !== 'Directory') continue
    const type = String(e.getAttribute('type') || '')
    const rk = String(e.getAttribute('ratingKey') || '')
    if (!rk || seen.has(rk)) continue
    seen.add(rk)
    const playable = tag === 'Video' && (type === 'movie' || type === 'episode')
    const leaf = tag === 'Directory' && type === 'movie'
    void parentId
    out.push({
      name: String(e.getAttribute('title') || '未命名'),
      path: playable || leaf ? `item:${rk}` : `kids:${rk}`,
      isDir: !(playable || leaf)
    })
  }
  return out
}

async function listWebdav(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  const base = normBase(cfg.url)
  const url = base + (path ? (path.startsWith('/') ? path : `/${path}`) : '/')
  const r = await httpRequestText(url, 'PROPFIND', {
    timeout: 15000,
    headers: { Depth: '1', ...basic(cfg) },
    body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><displayname/><resourcetype/><getcontentlength/><getcontenttype/></prop></propfind>`
  })
  if (r.status === 401 || r.status === 403) throw new Error('WebDAV 账号或密码不对')
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
  const doc = new DOMParser().parseFromString(r.text, 'text/xml')
  const resps = Array.from(doc.getElementsByTagName('*')).filter((e) => (e.localName || e.tagName) === 'response')
  const basePath = new URL(base + '/').pathname.replace(/\/+$/, '')
  const out: NasEntry[] = []
  for (const el of resps) {
    const hrefEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'href')
    const href = hrefEl?.textContent?.trim() || ''
    if (!href) continue
    let rel = ''
    try {
      rel = decodeURIComponent(new URL(href, base + '/').pathname)
    } catch {
      rel = href
    }
    if (rel.replace(/\/+$/, '') === basePath) continue
    const clean = rel.replace(/^\/+/, '').replace(/\/+$/, '')
    const isDir =
      Array.from(el.getElementsByTagName('*')).some((e) => (e.localName || e.tagName) === 'collection')
    const nameEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'displayname')
    let name = nameEl?.textContent?.trim() || decodeURIComponent(clean.split('/').pop() || '')
    // 有的服务目录 href 不带尾斜杠
    const seg = clean.startsWith(basePath.replace(/^\/+/, '')) ? clean.slice(basePath.replace(/^\/+/, '').length) : clean
    const finalPath = seg ? `${basePath}/${seg}` : rel
    const sizeEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'getcontentlength')
    const size = Number(sizeEl?.textContent || 0) || undefined
    const playable = !isDir && /\.(mp4|mkv|webm|m3u8|mov|avi|flv|ts)$/i.test(name)
    let playUrl: string | undefined
    if (playable) {
      try {
        const u = new URL(finalPath.replace(/^\/+/, ''), base + '/')
        if (cfg.username || cfg.password) {
          u.username = encodeURIComponent(cfg.username)
          u.password = encodeURIComponent(cfg.password)
        }
        playUrl = u.toString()
      } catch {
        playUrl = `${base}${finalPath}`
      }
    }
    out.push({ name: name || '未命名', path: finalPath, isDir, size, playUrl })
  }
  return out
}

export function nasList(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  if (cfg.type === 'jellyfin' || cfg.type === 'emby') return listJellyfin(cfg, path)
  if (cfg.type === 'plex') return listPlex(cfg, path)
  return listWebdav(cfg, path)
}

export { testNas }
/* ------------------------------------------------------------ Emby 电视端 */

const EMBY_ITEM_FIELDS =
  'Overview,ProductionYear,Genres,People,CommunityRating,OfficialRating,SeriesPrimaryImageTag,PrimaryImageAspectRatio,MediaSources,Path,RunTimeTicks'

async function embyItems(
  base: string,
  info: { token: string; userId: string },
  params: Record<string, string>
): Promise<any[]> {
  const uid = encodeURIComponent(info.userId)
  const q = new URLSearchParams(params)
  const data = await httpJson<any>(`${base}/Users/${uid}/Items?${q.toString()}`, {
    timeout: 15000,
    headers: embyHeaders(info.token)
  })
  return Array.isArray(data?.Items) ? data.Items : []
}

function embyEpisodeItem(ep: any, lineName: string, fallbackIndex: number): Episode {
  const n = Number(ep?.IndexNumber)
  const name =
    Number.isFinite(n) && n > 0 ? `第${String(n).padStart(2, '0')}集` : String(ep?.Name || `第${fallbackIndex + 1}集`)
  return {
    name,
    url: `mxplay://play?site=emby&flag=${encodeURIComponent(lineName)}&id=${encodeURIComponent(String(ep?.Id || ''))}`
  }
}

function embyLinesFromEpisodes(list: any[], lineName: string): PlayLine | null {
  const episodes = list
    .filter((ep) => ep && ep.Id)
    .map((ep, i) => embyEpisodeItem(ep, lineName, i))
  return episodes.length ? { name: lineName, episodes } : null
}

/** Emby 条目取详情：电影给单线路，剧集按季展开选集，集给单集播放 */
export async function embyDetail(cfg: NasConfig, id: string): Promise<VodDetail> {
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg.url)
  const uid = encodeURIComponent(info.userId)
  const item = await httpJson<any>(
    `${base}/Users/${uid}/Items/${encodeURIComponent(id)}?${new URLSearchParams({ Fields: EMBY_ITEM_FIELDS }).toString()}`,
    { timeout: 15000, headers: embyHeaders(info.token) }
  )
  if (!item || !item.Id) throw new Error('Emby 里找不到这个条目')

  const type = String(item.Type || '')
  const lines: PlayLine[] = []
  let title = String(item.Name || '未命名')

  if (type === 'Series') {
    const seasons = await embyItems(base, info, {
      ParentId: id,
      Recursive: 'false',
      IncludeItemTypes: 'Season',
      SortBy: 'IndexNumber,SortName',
      SortOrder: 'Ascending',
      Fields: 'ProductionYear,PrimaryImageAspectRatio'
    })
    const eps = await embyItems(base, info, {
      ParentId: id,
      Recursive: 'true',
      IncludeItemTypes: 'Episode',
      SortBy: 'ParentIndexNumber,IndexNumber,SortName',
      SortOrder: 'Ascending',
      Fields: 'Overview,ProductionYear,SeriesPrimaryImageTag,CommunityRating'
    })
    const used = new Set<string>()
    for (const s of seasons) {
      const sid = String(s.Id || '')
      const snum = Number(s.IndexNumber)
      const list = eps.filter((ep) => {
        const epSid = String(ep.SeasonId || '')
        if (epSid && sid) return epSid === sid
        return Number.isFinite(snum) && Number(ep.ParentIndexNumber) === snum
      })
      for (const ep of list) used.add(String(ep.Id))
      const lineName = String(s.Name || (Number.isFinite(snum) && snum > 0 ? `第${snum}季` : '正片'))
      const line = embyLinesFromEpisodes(list, lineName)
      if (line) lines.push(line)
    }
    const rest = eps.filter((ep) => !used.has(String(ep.Id)))
    if (rest.length) {
      if (!lines.length) {
        const line = embyLinesFromEpisodes(rest, '全部剧集')
        if (line) lines.push(line)
      } else {
        const groups = new Map<number, any[]>()
        for (const ep of rest) {
          const k = Number(ep.ParentIndexNumber) || 0
          const arr = groups.get(k) ?? []
          arr.push(ep)
          groups.set(k, arr)
        }
        for (const [k, list] of groups) {
          const line = embyLinesFromEpisodes(list, k > 0 ? `第${k}季` : '其他')
          if (line) lines.push(line)
        }
      }
    }
    if (!lines.length) throw new Error('Emby 里这部剧没有可播放的剧集')
  } else if (type === 'Season') {
    const eps = await embyItems(base, info, {
      ParentId: id,
      Recursive: 'false',
      IncludeItemTypes: 'Episode',
      SortBy: 'IndexNumber,SortName',
      SortOrder: 'Ascending',
      Fields: 'Overview,ProductionYear,SeriesPrimaryImageTag,CommunityRating'
    })
    const lineName = String(item.Name || (Number(item.IndexNumber) > 0 ? `第${item.IndexNumber}季` : '本季'))
    const line = embyLinesFromEpisodes(eps, lineName)
    if (line) lines.push(line)
    if (!lines.length) throw new Error('Emby 里这一季没有可播放的剧集')
    title = [item.SeriesName, item.Name].filter(Boolean).join(' · ') || title
  } else if (type === 'Episode') {
    const lineName =
      String(item.SeasonName || '') ||
      (Number(item.ParentIndexNumber) > 0 ? `第${item.ParentIndexNumber}季` : '正片')
    const line = embyLinesFromEpisodes([item], lineName)
    if (line) lines.push(line)
    title = String(item.SeriesName || item.Name || '影片')
  } else if (EMBY_PLAYABLE.has(type)) {
    const line = embyLinesFromEpisodes([item], '正片')
    if (line) lines.push(line)
  } else {
    throw new Error('这个 Emby 条目不是可播放的影片')
  }

  const people = Array.isArray(item.People) ? item.People : []
  const names = (kind: string, max: number): string =>
    people
      .filter((p: any) => String(p?.Type || '').toLowerCase() === kind)
      .map((p: any) => String(p?.Name || '').trim())
      .filter(Boolean)
      .slice(0, max)
      .join(' / ')
  const genres = Array.isArray(item.Genres) ? item.Genres.slice(0, 3).join(' / ') : ''
  const kindLabel =
    type === 'Series' || type === 'Season' || type === 'Episode' ? '剧集' : type === 'Movie' ? '电影' : type
  const score = Number(item.CommunityRating)

  return {
    siteId: 'emby',
    siteName: 'Emby',
    vodId: String(item.Id || id),
    name: title,
    sub: type === 'Episode' ? [embyEpCode(item), item.Name].filter(Boolean).join(' · ') : '',
    pic: embyPic(base, info.token, item) || '',
    remarks: genres || String(item.OfficialRating || ''),
    year: item.ProductionYear ? String(item.ProductionYear) : '',
    area: '',
    lang: '',
    actor: names('actor', 8),
    director: names('director', 3),
    content: String(item.Overview || ''),
    score: Number.isFinite(score) && score > 0 ? score.toFixed(1) : '',
    typeName: kindLabel,
    lines
  }
}

/** Emby 播放地址：MP4/WebM 直连静态流；MKV 等容器走 HLS 转码，避免电视 WebView 解不了封装 */
export async function embyStream(
  cfg: NasConfig,
  id: string
): Promise<{ url: string; headers?: Record<string, string> }> {
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg.url)
  const uid = encodeURIComponent(info.userId)
  let item: any = null
  try {
    item = await httpJson<any>(
      `${base}/Users/${uid}/Items/${encodeURIComponent(id)}?${new URLSearchParams({
        Fields: 'MediaSources,Path'
      }).toString()}`,
      { timeout: 12000, headers: embyHeaders(info.token) }
    )
  } catch {
    /* 拿不到媒体信息时退回静态直连 */
  }
  const ms = Array.isArray(item?.MediaSources) && item.MediaSources[0] ? item.MediaSources[0] : null
  const container = String(ms?.Container || item?.Container || '')
    .toLowerCase()
    .replace(/\s+/g, '')
  const streams = Array.isArray(ms?.MediaStreams) ? ms.MediaStreams : []
  const video = streams.find((s: any) => String(s?.Type || '').toLowerCase() === 'video')
  const codec = String(video?.Codec || '').toLowerCase()
  const mp4Like = /(?:^|,)(?:mp4|m4v|mov|webm)(?:,|$)/.test(container)
  const browserCodec = !codec || codec === 'h264' || codec === 'vp8' || codec === 'vp9' || codec === 'av1'
  const mediaSourceId = String(ms?.Id || id)
  if (!container || (mp4Like && browserCodec)) {
    return {
      url: `${base}/Videos/${encodeURIComponent(id)}/stream?static=true&MediaSourceId=${encodeURIComponent(mediaSourceId)}&api_key=${encodeURIComponent(info.token)}`,
      headers: { 'X-Emby-Token': info.token }
    }
  }
  const q = new URLSearchParams({
    DeviceId: 'moviesmx-tv',
    MediaSourceId: mediaSourceId,
    VideoCodec: 'h264',
    AudioCodec: 'aac,mp3',
    VideoBitrate: '6000000',
    AudioBitrate: '192000',
    MaxAudioChannels: '2',
    TranscodingProtocol: 'hls',
    TranscodingContainer: 'ts',
    SegmentContainer: 'ts',
    PlaySessionId: `mx${Date.now()}`,
    api_key: info.token
  })
  return {
    url: `${base}/Videos/${encodeURIComponent(id)}/master.m3u8?${q.toString()}`,
    headers: { 'X-Emby-Token': info.token }
  }
}

/** Emby 搜索：只返回电影/剧集，供全站搜索合并结果 */
export async function embySearch(cfg: NasConfig, keyword: string): Promise<Vod[]> {
  const kw = keyword.trim()
  if (!kw || !cfg.url || (cfg.type !== 'emby' && cfg.type !== 'jellyfin')) return []
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg.url)
  const list = await embyItems(base, info, {
    SearchTerm: kw,
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Series',
    Fields: 'ProductionYear,Overview,Genres,PrimaryImageAspectRatio,SeriesPrimaryImageTag,CommunityRating',
    SortBy: 'SortName',
    SortOrder: 'Ascending',
    Limit: '24'
  })
  return list.map((it) => {
    const e = embyEntry(base, info.token, it)
    const score = Number(it?.CommunityRating)
    return {
      siteId: 'emby',
      siteName: 'Emby',
      vodId: e.path,
      name: e.name,
      pic: e.pic || '',
      remarks: e.sub || '',
      year: it?.ProductionYear ? String(it.ProductionYear) : '',
      area: '',
      lang: '',
      actor: '',
      director: '',
      content: String(it?.Overview || ''),
      score: Number.isFinite(score) && score > 0 ? score.toFixed(1) : '',
      typeName: String(it?.Type || '') === 'Series' ? '剧集' : '电影'
    }
  })
}
