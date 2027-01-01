import type {
  CatKey,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  PlayPayload,
  Site,
  Subscription,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { CURATED, curatedRank } from '@shared/curated'
import { decodeHtmlText, detailSite, fetchText, listClasses, listSite, looksLikeMaccmsXml, searchSite, searchSiteFast } from './cms'
import { clearM3uCache, looksLikeM3u, m3uClasses, m3uDetail, m3uList, m3uSearch, validateM3uText } from './m3u'
import { catPawSites, catPawWebsiteUrl, clearJsCache, prepareCatPawBundle, runtimeClasses, runtimeDetail, runtimeList, runtimePlay, runtimeSearch, type RuntimePlayInfo } from './runtime'
import { loadSubText } from './subtext'
import { warmPythonScriptCache } from './pythonRuntime'
import { embyDetail, embySearch, embyStream, getNasConfig } from './nas'
import { catFilterActive, FILTER_CATS, genreTextMatches, matchCatFilter, normalizeCatFilter, type CatFilter, type FilterCat } from '@shared/catfilter'
import { loadLive } from './live'
import { PRESET_CCTV, PRESET_LIVE, PRESET_SITES } from './preset'
import { byRank, rankOf } from './siteRank'
import { followsStore, getSettings, libStore, newId, subsStore } from './stores'
import { addPrivateFavorite, filterHiddenSubs, isPrivateModeActive, recordPrivateHistory } from './privacy'
import { decodeConfigPayload } from './configDecode'
import { normalizeHtmlRules } from './htmlRules'
import { absoluteRuntimeUrl, setSpiderPeerResolver, spiderRuntimeStatus } from './spider'
import { blockedCatPawSiteIds, isBlockedCatPawSite, normalizeBlockedCatPawSub, normalizeBlockedCatPawSubs } from './catPawPolicy'

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number | string
  kind?: string
  enabled?: boolean
  ext?: unknown
  jar?: string
  spider?: string
  rules?: unknown
  header?: unknown
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: ({ name?: string; url?: string } | string)[]
  urls?: unknown
  repos?: unknown
  storeHouse?: unknown
  depots?: unknown
  spider?: unknown
  api?: unknown
  name?: unknown
  key?: unknown
  list?: unknown
  class?: unknown
}

function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function cleanUrlText(s: string): string {
  return s.replace(/^\uFEFF/, '').trim()
}

/** TVBox 配置经常带 // 注释、尾逗号，宽松解析一下，别一上来就判死 */
function parseLooseJson(text: string): unknown {
  const clean = cleanUrlText(text)
  let out = ''
  let inStr = false
  let quote = ''
  let esc = false
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) {
        inStr = false
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = true
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && clean[i + 1] === '/') {
      while (i < clean.length && clean[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && clean[i + 1] === '*') {
      i += 2
      while (i < clean.length && !(clean[i] === '*' && clean[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  out = out.replace(/,\s*([}\]])/g, '$1')
  return JSON.parse(out)
}

function resolveRefUrl(ref: string, base?: string): string {
  const t = ref.trim()
  if (!t) return t
  if (/^https?:\/\//i.test(t) || /^content:\/\//i.test(t)) return t
  if (/^[a-z]:[\\/]/i.test(t)) return t
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return t
  if (!base) return t
  if (/^content:\/\//i.test(base)) return t
  if (!/^https?:\/\//i.test(base)) return t
  try {
    return new URL(t, base).toString()
  } catch {
    return t
  }
}

/** TVBox 里写相对路径的 api 很常见，按订阅地址补全；csp_/cat:/drpy: 等规则标识保持原样 */
function resolveSiteApi(apiRaw: string, base?: string): string {
  if (!apiRaw) return apiRaw
  if (/^(?:csp_|cat:|drpy|js:|xbpq|catpaw:)/i.test(apiRaw)) return apiRaw
  if (/^[a-z][a-z0-9+.-]*:/i.test(apiRaw) || /^[a-z]:[\\/]/i.test(apiRaw)) return apiRaw
  if (!base || !/^https?:\/\//i.test(base)) return apiRaw
  try {
    return new URL(apiRaw, base).toString()
  } catch {
    return apiRaw
  }
}

/** 解析 TVBox 站点的 ext：支持相对路径、ext 对象里的相对字段，以及 a$$$b 这种多段拼接 */
function extOf(s: TvBoxSite, baseUrl?: string, apiRaw?: string): string | undefined {
  const raw = s.ext
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string') {
    let ext = raw
    const isDrpy = /^csp_(?:drpy|hipy)/i.test(apiRaw ?? '') || /drpy/i.test(apiRaw ?? '')
    if (/^\.{1,2}\//.test(ext.trim())) ext = resolveRefUrl(ext, baseUrl)
    else if (isDrpy && !ext.trimLeft().startsWith('{') && !/\b(?:function|=>|var |let |const |class )\b/.test(ext)) {
      ext = resolveRefUrl(ext, baseUrl)
    } else if (ext.includes('$$$')) {
      ext = ext
        .split('$$$')
        .map((part) => (/^\.{1,2}\//.test(part.trim()) ? resolveRefUrl(part.trim(), baseUrl) : part))
        .join('$$$')
    }
    return ext
  }
  if (typeof raw === 'object') {
    const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
    for (const field of ['json', 'url', 'rule', 'config', 'commonConfig', 'token', 'ext']) {
      const val = copy[field]
      if (typeof val === 'string' && /^\.{1,2}\//.test(val.trim()) && baseUrl) {
        copy[field] = resolveRefUrl(val.trim(), baseUrl)
      }
    }
    return JSON.stringify(copy)
  }
  return String(raw)
}

/** 第三方 TVBox 配置里的站点类型映射到 MovieSMX 的站点类型 */
function siteKindOf(s: TvBoxSite, api: string): Site['kind'] {
  const raw = `${s.kind ?? ''} ${s.type ?? ''} ${api}`.toLowerCase()
  if (raw.includes('bili')) return 'bili'
  if (/bilibili\.com/i.test(api)) return 'bili'
  if (/\.m3u8?(?:[?#]|$)/i.test(api)) return 'm3u'
  if (/\.py(?:[?#]|$)/i.test(api)) return 'python'
  if (/\.m?js(?:[?#]|$)/i.test(api)) return 'drpy'
  return undefined
}

function headerOf(s: TvBoxSite): string | undefined {
  if (!s.header || typeof s.header !== 'object' || Array.isArray(s.header)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(s.header as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v
  }
  return Object.keys(out).length ? JSON.stringify(out) : undefined
}

function htmlRulesOf(s: TvBoxSite): string | undefined {
  let raw: unknown = s.rules
  if (raw === undefined || raw === null) {
    const ext = s.ext
    if (ext && typeof ext === 'object' && !Array.isArray(ext)) raw = (ext as Record<string, unknown>).rules
  }
  const rules = normalizeHtmlRules(raw)
  return rules ? JSON.stringify(rules) : undefined
}

/** 第三方配置里的站点：补全相对地址、识别 Python / Java Spider / 网页规则，并给 id 加订阅前缀防冲突 */
function toSites(
  raw: TvBoxSite[] | undefined,
  stamp: number,
  baseUrl?: string,
  rootSpiderRaw?: string
): Site[] {
  const out: Site[] = []
  const scope = shortHash(baseUrl || 'config')
  const usedIds = new Set<string>()
  const rootSpider = rootSpiderRaw ? absoluteRuntimeUrl(String(rootSpiderRaw), baseUrl || '') : ''
  const makeId = (key: string, api: string): string => {
    const base = `${scope}_${key || shortHash(api)}`
    let id = base
    let n = 2
    while (usedIds.has(id)) id = `${base}_${n++}`
    usedIds.add(id)
    return id
  }
  for (const s of raw ?? []) {
    if (!s || typeof s !== 'object') continue
    const apiRaw = String(s.api ?? '').trim()
    const name = String(s.name ?? s.key ?? '').trim()
    if (!name && !apiRaw) continue
    const key = String(s.key ?? '').trim() || name || apiRaw || `site_${out.length}`
    const apiResolved = resolveSiteApi(apiRaw, baseUrl)
    const ext = extOf(s, baseUrl, apiResolved)
    const header = headerOf(s)
    const rules = htmlRulesOf(s)
    const declaredType = Number(s.type)
    const lower = `${s.kind ?? ''} ${s.type ?? ''} ${apiResolved} ${s.jar ?? ''}`.toLowerCase()
    const jarResolved = s.jar ? absoluteRuntimeUrl(String(s.jar), baseUrl || '') : ''
    const id = makeId(key, apiResolved || apiRaw)
    const siteBase: Site = {
      id,
      name: name || '未命名站点',
      api: apiResolved || apiRaw,
      enabled: s.enabled !== false,
      ...(ext ? { ext } : {}),
      ...(header ? { header } : {}),
      syncedAt: stamp
    }
    const unsupported = (reason: string): void => {
      out.push({
        ...siteBase,
        enabled: false,
        disabledReason: reason,
        ...(ext ? { ext } : {})
      })
    }

    // 0. 网页规则站：type 1 + rules 选择器（也有不带 type 只写 rules 的）
    if (rules && (!apiResolved || /^https?:\/\//i.test(apiResolved))) {
      if (/\{(?:wd|kw|key|keyword)\}/i.test(apiRaw)) {
        out.push({ ...siteBase, api: apiRaw, kind: 'html', rules, ...(baseUrl ? { configUrl: baseUrl } : {}) })
        continue
      }
      out.push({ ...siteBase, kind: 'html', rules, ...(baseUrl ? { configUrl: baseUrl } : {}) })
      continue
    }

    // 1. Python 规则源：远程 .py 脚本交给内置 Chaquopy Python 运行时，脚本首次使用时下载并按哈希缓存
    if (
      /\.py(?:[?#]|$)/i.test(apiRaw) ||
      /\.py(?:[?#]|$)/i.test(apiResolved) ||
      /^py_/i.test(key) ||
      /^py_/i.test(apiRaw)
    ) {
      if (/^https?:\/\//i.test(apiResolved)) {
        out.push({
          ...siteBase,
          api: apiResolved,
          kind: 'python',
          ...(baseUrl ? { configUrl: baseUrl } : {})
        })
      } else {
        unsupported('Python 规则源（缺少可访问的 .py 脚本地址）')
      }
      continue
    }

    // 2. HTTP(S) 直连：CMS / M3U / JS
    if (/^https?:\/\//i.test(apiResolved)) {
      const kind = siteKindOf(s, apiResolved)
      out.push({ ...siteBase, api: apiResolved, ...(kind ? { kind } : {}) })
      continue
    }

    // 3. csp_*：XBPQ 配置 / drpy JS / CatPaw 服务包 / Java Spider / 其它专用 csp_
    if (/^(?:csp_|cat:|drpy|js:|xbpq)/i.test(apiResolved) || lower.includes('xbpq')) {
      const extStr = ext
      if (lower.includes('xbpq') || lower.includes('xbiu')) {
        out.push({ ...siteBase, api: `xbpq://${encodeURIComponent(key)}`, kind: 'xbpq', ...(extStr ? { ext: extStr } : {}) })
        continue
      }
      if (lower.includes('catpaw') || /cat:node/i.test(apiResolved)) {
        if (extStr && /\.m?js(?:\.md5)?(?:[?#]|$)/i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        } else {
          unsupported('CatPaw/Node 规则源（当前配置没有可直接导入的 JS 入口）')
        }
        continue
      }
      if (lower.includes('drpy') || lower.includes('hipy') || /\.m?js(?:[?#]|$)/i.test(extStr ?? '')) {
        if (extStr && /^https?:\/\//i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        } else {
          unsupported('drpy 规则源（缺少可访问的 JS 脚本地址）')
        }
        continue
      }
      // Java Spider：csp_ 接口 + 根级 spider 或站点级 jar
      if (/^csp_/i.test(apiResolved) && (rootSpider || jarResolved || s.jar)) {
        out.push({
          ...siteBase,
          api: apiResolved,
          kind: 'jar',
          runtimeKey: key,
          spider: rootSpider || jarResolved,
          ...(jarResolved ? { jar: jarResolved } : {}),
          ...(baseUrl ? { configUrl: baseUrl } : {}),
          ...(header ? { header } : {})
        })
        continue
      }
      unsupported(
        /^csp_/i.test(apiResolved)
          ? 'Java Spider 站点缺少 spider/jar 配置，无法初始化'
          : '暂不支持该类型的 TVBox 站点'
      )
      continue
    }

    // 4. 猫源生成的 catpaw://（从备份恢复时出现）
    if (/^catpaw:\/\//i.test(apiRaw)) {
      out.push({ ...siteBase, api: apiRaw, kind: 'catpaw' })
      continue
    }
    if (declaredType === 3) {
      unsupported('TVBox Spider 站点格式不受支持')
    }
  }
  return out
}

function stableHash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return 'api'
  }
}

function singleApiSiteId(url: string): string {
  const host = hostOf(url).replace(/[^a-z0-9.-]/gi, '_') || 'api'
  return `api_${host}_${stableHash(url)}`
}

function singleApiSite(url: string, name: string | undefined, stamp: number): Site {
  return {
    id: singleApiSiteId(url),
    name: name?.trim() || hostOf(url) || '苹果CMS站点',
    api: url,
    kind: 'cms',
    enabled: true,
    syncedAt: stamp
  }
}

function isSingleApiJson(json: unknown): boolean {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false
  const j = json as TvBoxConfig & { code?: unknown; msg?: unknown; page?: unknown; total?: unknown }
  if (j.sites != null || j.lives != null || j.urls != null || j.storeHouse != null || j.depots != null) return false
  if (Array.isArray(j.list) || Array.isArray(j.class)) return true
  if (j.code === 1 && Array.isArray(j.list)) return true
  return j.code === 1 && 'msg' in j && (typeof j.page === 'number' || typeof j.total === 'number')
}

function repoEntries(json: TvBoxConfig): { url: string; name?: string }[] {
  const out: { url: string; name?: string }[] = []
  for (const key of ['urls', 'repos', 'storeHouse', 'depots'] as const) {
    const val = json[key]
    const arr = Array.isArray(val) ? val : typeof val === 'string' ? [val] : []
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        const u = item.trim()
        if (u.includes('/') || /^https?:\/\//i.test(u)) out.push({ url: u })
      } else if (item && typeof item === 'object') {
        const o = item as {
          url?: unknown
          sourceUrl?: unknown
          api?: unknown
          name?: unknown
          sourceName?: unknown
          title?: unknown
        }
        const rawUrl = [o.url, o.sourceUrl, o.api].find((v) => typeof v === 'string' && v.trim()) as string | undefined
        if (!rawUrl) continue
        const u = rawUrl.trim()
        if (
          !/^https?:\/\//i.test(u) &&
          !u.startsWith('//') &&
          !u.startsWith('/') &&
          !u.startsWith('./') &&
          !u.startsWith('../') &&
          !/^[^\s]+\.[a-zA-Z0-9]{1,8}(?:[?#].*)?$/.test(u)
        ) {
          continue
        }
        const nm = [o.name, o.sourceName, o.title].find((v) => typeof v === 'string' && v.trim()) as string | undefined
        out.push({ url: u, name: nm?.trim() })
      }
    }
  }
  return out
}

function detectJsKind(code: string): 'drpy' | 'catvod' {
  if (/__jsEvalReturn|class\s+Spider\b|homeContent\s*[:(]/.test(code)) return 'catvod'
  return 'drpy'
}

interface ParsedSubscription {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
}

/** 解析一份配置文本：M3U / 单仓 / 多仓 / 单接口；多仓递归展开并限制深度、去重循环引用 */
async function parseConfigBody(
  text: string,
  sourceUrl: string,
  stamp: number,
  depth: number,
  visited: Set<string>,
  repoName?: string
): Promise<{ sites: Site[]; live: { name: string; url: string }[]; singleApi: boolean }> {
  const body = decodeConfigPayload(cleanUrlText(text), sourceUrl)
  if (!body) {
    throw new Error('这个地址返回的内容是空的，可能接口已经失效或需要验证，换一个接口地址试试')
  }
  if (looksLikeM3u(body)) {
    validateM3uText(body)
    return {
      sites: [
        {
          id: `m3u_${shortHash(sourceUrl)}`,
          name: repoName || 'M3U 点播源',
          api: sourceUrl,
          kind: 'm3u',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false
    }
  }
  // 苹果CMS XML 接口（provide/vod/at/xml）直接当单接口站点导入
  if (looksLikeMaccmsXml(body)) {
    if (!/^https?:\/\//i.test(sourceUrl)) {
      throw new Error('这个 XML 接口需要填写完整的 http(s) 接口地址，不能只粘贴本地文件内容')
    }
    return {
      sites: [singleApiSite(sourceUrl, repoName, stamp)],
      live: [],
      singleApi: true
    }
  }
  if (body.startsWith('<')) {
    throw new Error('这个地址返回的是网页（HTML），不是订阅配置 JSON 或 M3U 播放列表；可能地址失效，或者把网站首页填进来了')
  }
  let parsedJson: unknown
  try {
    parsedJson = parseLooseJson(body)
  } catch {
    throw new Error('这个地址返回的内容不是有效的 JSON / M3U 配置，可能不是订阅接口，或者内容已经损坏')
  }
  let json: TvBoxConfig
  if (Array.isArray(parsedJson)) {
    json = { sites: parsedJson as TvBoxSite[] }
  } else if (parsedJson && typeof parsedJson === 'object') {
    json = parsedJson as TvBoxConfig
  } else {
    throw new Error('这个配置格式不对：最外层应该是一个 JSON 对象或 sites 数组')
  }
  // 单站点对象：{ key/name, api, ... } 自动包成 sites 数组
  if (
    json.sites == null &&
    json.urls == null &&
    json.storeHouse == null &&
    json.depots == null &&
    typeof json.api === 'string' &&
    (typeof json.name === 'string' || typeof json.key === 'string')
  ) {
    json = { sites: [json as unknown as TvBoxSite] }
  }
  const repos = repoEntries(json)
  if (repos.length) {
    if (depth >= 6) throw new Error('多仓嵌套超过 6 层，可能配置写错了或者循环引用')
    const sites: Site[] = []
    const liveMap = new Map<string, { name: string; url: string }>()
    const failed: string[] = []
    for (const repo of repos) {
      const childUrl = resolveRefUrl(repo.url, sourceUrl)
      if (visited.has(childUrl)) continue
      visited.add(childUrl)
      try {
        const childText = await loadSubText(childUrl, 15000)
        const child = await parseConfigBody(childText, childUrl, stamp, depth + 1, visited, repo.name)
        const prefix = repo.name?.trim()
        for (const s of child.sites) {
          const site = prefix && !s.name.startsWith(prefix) ? { ...s, name: `${prefix} · ${s.name}` } : s
          if (!sites.some((x) => x.api === site.api && x.name === site.name)) sites.push(site)
        }
        for (const l of child.live) if (!liveMap.has(l.url)) liveMap.set(l.url, l)
      } catch (err) {
        failed.push(`${repo.name || repo.url}: ${(err as Error).message}`)
      }
    }
    if (!sites.length && !liveMap.size) {
      throw new Error(`多仓里的子仓都读取失败${failed[0] ? `：${failed[0]}` : ''}`)
    }
    return { sites, live: [...liveMap.values()], singleApi: false }
  }
  if (Array.isArray(json.sites) && json.sites.length > 0) {
    const rootSpider =
      typeof json.spider === 'string' ? json.spider : typeof json.spider === 'number' ? String(json.spider) : ''
    const sites = toSites(json.sites, stamp, sourceUrl, rootSpider)
    if (!sites.length) {
      const apis = json.sites.map((s) => String((s && s.api) || '').trim()).filter(Boolean)
      const cspCount = apis.filter((a) => /^csp_/i.test(a)).length
      const pyCount = apis.filter((a) => /\.py(?:[?#]|$)/i.test(a)).length
      const sample = [...new Set(apis.filter((a) => /^(?:csp_|jar|cat:|py:|drpy)/i.test(a)))].slice(0, 3).join('、')
      if (pyCount) {
        throw new Error(`这个配置里的 ${pyCount} 个 Python 站点缺少可访问的 .py 脚本地址${sample ? `（${sample}）` : ''}，暂时导入不了。`)
      }
      if (cspCount || sample) {
        throw new Error(
          `这个配置里有 ${json.sites.length} 个站点，但都缺少可用的 spider/jar 配置${sample ? `（${sample}）` : ''}，暂时无法初始化 Java Spider。`
        )
      }
      throw new Error(
        '这个配置里没有可用的站点（sites 里没有可识别的接口、脚本、Java Spider、网页规则或 M3U 地址）'
      )
    }
    const rawLives = json.lives ?? []
    const live = (Array.isArray(rawLives) ? rawLives : [rawLives])
      .map((l) => {
        if (typeof l === 'string') return { name: '直播源', url: l.trim() }
        if (l && typeof l === 'object' && typeof l.url === 'string') return { name: l.name ?? '直播源', url: l.url }
        return null
      })
      .filter((l): l is { name: string; url: string } => Boolean(l && l.url))
    return { sites, live, singleApi: false }
  }
  if (/^https?:\/\//i.test(sourceUrl) && isSingleApiJson(json)) {
    return { sites: [singleApiSite(sourceUrl, repoName, stamp)], live: [], singleApi: true }
  }
  throw new Error('这个配置里没有可用的站点：支持 TVBox sites 配置、多仓 urls/repos、苹果CMS 单接口和 M3U 点播列表')
}

interface LoadedSub {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
  sourceType: 'config' | 'single' | 'm3u' | 'catpaw' | 'js' | 'python'
}

async function loadSubscription(clean: string, customName: string | undefined, stamp: number): Promise<LoadedSub> {
  // 独立 .py 脚本订阅：直接识别为 Python 片源并缓存脚本
  if (/\.py(?:[?#]|$)/i.test(clean)) {
    const code = await loadSubText(clean, 20000)
    if (!code.trim()) throw new Error('这个 Python 脚本是空的')
    if (/^\s*<(?:!doctype|html)\b/i.test(code)) {
      throw new Error('这个地址返回的是网页，不是 Python 脚本；可能地址失效了')
    }
    await warmPythonScriptCache(clean, code, stamp)
    const name = customName?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.py(?:[?#].*)?$/i, '') || 'Python 片源'
    return {
      sites: [
        {
          id: `py_${shortHash(clean)}`,
          name,
          api: clean,
          kind: 'python',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false,
      sourceType: 'python'
    }
  }
  // 猫源标准入口 .js.md5，或者直接填打包好的猫源 index.js
  if (/\.js\.md5(?:[?#]|$)/i.test(clean)) {
    const installed = await prepareCatPawBundle(clean)
    if (!installed) throw new Error('猫源入口不是有效的 .js.md5 地址')
    const sites = await catPawSites(clean)
    return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
  }
  if (/\.m?js(?:[?#]|$)/i.test(clean)) {
    let bundle = null
    try {
      bundle = await prepareCatPawBundle(clean)
    } catch (err) {
      if (!/\.js\.md5/i.test(clean)) throw err
    }
    if (bundle) {
      const sites = await catPawSites(clean)
      return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    }
    const code = await loadSubText(clean, 20000)
    if (!code.trim()) throw new Error('这个 JS 文件是空的')
    const name = customName?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.m?js$/i, '') || 'JS 片源'
    return {
      sites: [
        {
          id: `js_${shortHash(clean)}`,
          name,
          api: clean,
          kind: detectJsKind(code),
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false,
      sourceType: 'js'
    }
  }
  const text = await loadSubText(clean, 15000)
  const parsed = await parseConfigBody(text, clean, stamp, 0, new Set())
  const sourceType: LoadedSub['sourceType'] = parsed.singleApi
    ? 'single'
    : parsed.sites.length === 1 && parsed.sites[0].kind === 'm3u'
      ? 'm3u'
      : 'config'
  return { ...parsed, sourceType }
}

function subDefaultName(clean: string, customName: string | undefined, loaded: LoadedSub): string {
  if (customName?.trim()) return customName.trim()
  if (loaded.sourceType === 'single') return hostOf(clean) || '苹果CMS站点'
  if (loaded.sourceType === 'catpaw') {
    try {
      return `猫源 · ${new URL(clean).hostname}`
    } catch {
      return '猫源'
    }
  }
  return clean.split(/[\\/]/).pop()?.replace(/\.(?:json|m3u8?|txt|m?js|js\.md5|py)$/i, '') || '订阅'
}

export function listSubs(): Subscription[] {
  return filterHiddenSubs(subsStore.get())
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  const isFile = !/^https?:\/\//i.test(clean)
  if (isFile && !/^content:\/\//i.test(clean)) {
    if (/^[a-z0-9\u4e00-\u9fa5.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(clean)) {
      throw new Error('网址需要以 http:// 或 https:// 开头，填完整地址再试')
    }
    throw new Error('本地订阅文件请点「选择本地文件」用系统文件选择器选取')
  }
  const existing = subsStore.get().find((s) => s.url === clean)
  if (existing) return existing
  const stamp = Date.now()
  const loaded = await loadSubscription(clean, name, stamp)
  const sub: Subscription = {
    id: newId('sub'),
    name: subDefaultName(clean, name, loaded),
    url: clean,
    enabled: true,
    sites: loaded.sites,
    live: loaded.live,
    syncedAt: stamp,
    sourceType: loaded.sourceType
  }
  subsStore.update((list) => [...list, sub])
  return sub
}

/** 用 SAF 选中的本地文件直接导入订阅（content:// URI） */
export function addSubFromUri(uri: string, fileName: string, name?: string): Promise<Subscription> {
  if (!/^content:\/\//i.test(uri)) return Promise.reject(new Error('本地文件地址无效'))
  const displayName = name?.trim() || fileName.replace(/\.(?:json|m3u8?|txt|m?js|js\.md5)$/i, '') || '本地订阅'
  return addSub(uri, displayName)
}

export function removeSub(id: string): Subscription[] {
  return subsStore.update((list) => list.filter((s) => s.id !== id))
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  return subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
}

export function setSubHidden(id: string, hidden: boolean): Subscription[] {
  return subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, hidden: hidden || undefined } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subsStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    const stamp = Date.now()
    let loaded: LoadedSub
    const isCatPaw =
      /\.js\.md5(?:[?#]|$)/i.test(sub.url) ||
      sub.sourceType === 'catpaw' ||
      (sub.sites.length > 0 && sub.sites.every((s) => s.kind === 'catpaw'))
    if (isCatPaw) {
      await prepareCatPawBundle(sub.url)
      const sites = await catPawSites(sub.url)
      loaded = { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    } else {
      loaded = await loadSubscription(sub.url, sub.name, stamp)
    }
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const oldNamed = new Map(sub.sites.map((s) => [`${s.api}|${s.name}`, s]))
    const sites = loaded.sites.map((s) => ({
      ...s,
      id: oldNamed.get(`${s.api}|${s.name}`)?.id ?? old.get(s.api)?.id ?? s.id
    }))
    const next = normalizeBlockedCatPawSub({
      ...sub,
      sites,
      live: loaded.live,
      syncedAt: stamp,
      error: undefined,
      sourceType: loaded.sourceType
    })
    subsStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    clearM3uCache()
    clearJsCache()
    return next
  } catch (err) {
    const msg = (err as Error).message
    subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, error: msg } : s)))
    throw err
  }
}

export async function syncAll(): Promise<Subscription[]> {
  const subs = subsStore.get()
  await Promise.allSettled(subs.map((s) => syncSub(s.id)))
  return subsStore.get()
}

/** 订阅列表里的「配置」按钮：猫源打开它的本地配置页，其它订阅返回空 */
export async function subConfigUrl(id: string): Promise<string> {
  const sub = subsStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  if (sub.sourceType !== 'catpaw' && !/\.js\.md5(?:[?#]|$)/i.test(sub.url)) return ''
  return catPawWebsiteUrl(sub.url)
}

/** 把 mxplay:// 选集参数换成脚本源的最终播放地址 */
export async function resolveRuntimePlay(siteId: string, flag: string, id: string): Promise<RuntimePlayInfo> {
  if (siteId === 'emby') {
    const info = await embyStream(getNasConfig(), id)
    return { url: info.url, parse: 0, headers: info.headers, kind: 'emby' }
  }
  const site = subsStore.get().flatMap((s) => s.sites).find((x) => x.id === siteId) ?? activeSites().find((x) => x.id === siteId)
  if (!site) throw new Error('找不到对应的片源站点，可能订阅已被删除')
  if (site.kind === 'm3u') {
    const d = await m3uDetail(site, id)
    const ep = d?.lines.flatMap((l) => l.episodes).find((e) => e.name === flag) ?? d?.lines.flatMap((l) => l.episodes).find((e) => e.url === id)
    if (ep?.url) return { url: ep.url, parse: 0, kind: 'm3u' }
    throw new Error('M3U 片源里找不到这一集')
  }
  if (isScriptSite(site)) return runtimePlay(site, flag, id)
  throw new Error('这个片源不支持 mxplay 解析')
}

export function activeSites(): Site[] {
  const list = filterHiddenSubs(subsStore.get())
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled && !isBlockedCatPawSite(s))
  return byRank(list)
}

/** 只给 CMS 直连站用的列表（健康检查、漫威/DC 重扫不走脚本源 / M3U / 猫源） */
export function cmsSites(): Site[] {
  return activeSites().filter((s) => !s.kind || s.kind === 'cms')
}

function isCms(site: Site): boolean {
  return !site.kind || site.kind === 'cms'
}

function isScriptSite(site: Site): boolean {
  return (
    site.kind === 'drpy' ||
    site.kind === 'catvod' ||
    site.kind === 'xbpq' ||
    site.kind === 'catpaw' ||
    site.kind === 'jar' ||
    site.kind === 'html' ||
    site.kind === 'python'
  )
}

/** Java Spider 需要同一订阅里的全部 jar 站点一起初始化 */
setSpiderPeerResolver((site) => {
  const sub = subsStore.get().find((s) => s.sites.some((x) => x.id === site.id))
  if (!sub) return [site]
  const peers = sub.sites.filter((s) => s.kind === 'jar')
  return peers.length ? peers : [site]
})

async function listClassesAny(site: Site): Promise<{ id: string; pid: string; name: string }[]> {
  if (site.kind === 'm3u') return m3uClasses(site)
  if (isScriptSite(site)) return runtimeClasses(site)
  if (site.kind === 'bili') return []
  return listClasses(site)
}

async function listAny(site: Site, page = 1, typeId?: string, timeout = 12000): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uList(site, page, typeId, timeout)
  if (isScriptSite(site)) return runtimeList(site, page, typeId, timeout)
  if (site.kind === 'bili') return []
  return listSite(site, page, typeId, timeout)
}

async function searchAny(site: Site, wd: string, timeout = 7000, retries = 1): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uSearch(site, wd, timeout)
  if (isScriptSite(site)) return runtimeSearch(site, wd, timeout)
  if (site.kind === 'bili') return []
  return searchSite(site, wd, timeout, retries)
}

async function searchAnyFast(site: Site, wd: string, timeout = 4500): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uSearch(site, wd, timeout)
  if (isScriptSite(site)) return runtimeSearch(site, wd, timeout)
  if (site.kind === 'bili') return []
  return searchSiteFast(site, wd, timeout)
}

async function detailAny(site: Site, vodId: string, mode: 'detail' | 'videolist' = 'detail'): Promise<VodDetail | null> {
  if (site.kind === 'm3u') return m3uDetail(site, vodId)
  if (isScriptSite(site)) return runtimeDetail(site, vodId)
  if (site.kind === 'bili') return null
  return detailSite(site, vodId, mode)
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T)
  const running = inflight.get(key)
  if (running) return running as Promise<T>
  const p = load()
    .then((data) => {
      cache.set(key, { at: Date.now(), data })
      return data
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/* ------------------------------------------------------------------ 首页 */

const HOME_BUCKETS: { title: string; match: RegExp }[] = [
  { title: '动漫', match: /(动漫|动画|番剧|国漫|日漫)/ },
  { title: '综艺', match: /(综艺|真人秀|脱口秀)/ },
  { title: '纪录片', match: /(纪录)/ },
  { title: '电影', match: /(电影|片$)/ },
  { title: '电视剧', match: /(剧|连续)/ }
]

function bucketOf(typeName: string): string | null {
  const name = typeName.trim()
  if (!name) return null
  for (const b of HOME_BUCKETS) if (b.match.test(name)) return b.title
  return null
}

/* 分类/首页片流不展示的成人向类型；单独搜索片名不受影响 */
const BLOCKED_TYPE = /(伦理|色情|情色|三级|福利|理论片|成人|写真|热舞|女优|(^|[^a-z])av([^a-z]|$))/i

function isBlockedType(name?: string): boolean {
  return BLOCKED_TYPE.test(String(name ?? ''))
}

export async function home(): Promise<HomeSection[]> {
  const sites = activeSites().slice(0, 3)
  const limit = getSettings().homeLimit

  const pages = await Promise.all(
    sites.flatMap((site) =>
      [1, 2].map((pg) =>
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listAny(site, pg)).catch(() => [] as Vod[])
      )
    )
  )

  const seen = new Set<string>()
  const all: Vod[] = []
  for (const list of pages) {
    for (const vod of list) {
      if (isBlockedType(vod.typeName)) continue
      const key = `${vod.siteId}-${vod.vodId}`
      if (seen.has(key) || !vod.pic) continue
      seen.add(key)
      all.push(vod)
    }
  }
  if (!all.length) return []

  const buckets = new Map<string, Vod[]>()
  const byType = new Map<string, Vod[]>()
  for (const vod of all) {
    const b = bucketOf(vod.typeName)
    if (b) {
      const arr = buckets.get(b) ?? []
      if (arr.length < limit) arr.push(vod)
      buckets.set(b, arr)
    }
    if (vod.typeName) {
      const arr = byType.get(vod.typeName) ?? []
      arr.push(vod)
      byType.set(vod.typeName, arr)
    }
  }

  const sections: HomeSection[] = [{ key: 'latest', title: '最新上线', items: all.slice(0, limit) }]

  for (const b of HOME_BUCKETS) {
    if (sections.length >= 4) break
    const items = buckets.get(b.title)
    if (items && items.length >= 4) sections.push({ key: `b-${b.title}`, title: b.title, items })
  }

  if (sections.length < 4) {
    const extra = [...byType.entries()]
      .filter(([name]) => !HOME_BUCKETS.some((b) => b.title === name))
      .sort((a, b) => b[1].length - a[1].length)
    for (const [name, items] of extra) {
      if (sections.length >= 4) break
      if (items.length < 8) continue
      sections.push({ key: `t-${name}`, title: name, items: items.slice(0, limit) })
    }
  }

  if (sections.length) writeHomeCache(sections)
  return sections
}

const HOME_CACHE_KEY = 'moviesmx:home-cache'

function writeHomeCache(sections: HomeSection[]): void {
  try {
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), sections }))
  } catch {
    /* 写不进去只是少了预填，不影响功能 */
  }
}

/** 上次的首页片单，超过三天就不要了 */
export function homeCached(): HomeSection[] {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw) as { at?: number; sections?: HomeSection[] }
    if (!data.at || Date.now() - data.at > 3 * 86400_000) return []
    if (Array.isArray(data.sections)) {
      const blockedIds = blockedCatPawSiteIds(subsStore.get())
      return data.sections
        .map((s) => {
          if (isBlockedType(s.title)) return { ...s, items: [] }
          return {
            ...s,
            items: (s.items ?? []).filter(
              (v) => !isBlockedType(v.typeName) && !blockedIds.has(v.siteId)
            )
          }
        })
        .filter((s) => s.items?.length)
    }
    return []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 分类 */

export const CATS: { key: CatKey; title: string }[] = [
  { key: 'movie', title: '电影' },
  { key: 'tv', title: '剧集' },
  { key: 'show', title: '综艺' },
  { key: 'anime', title: '动漫' },
  { key: 'doc', title: '纪录片' }
]

const CAT_RULES: { key: CatKey; test: RegExp }[] = [
  { key: 'doc', test: /(纪录|记录|紀録|紀錄)/ },
  { key: 'anime', test: /(动漫|动画|番剧|国漫|漫畫|漫画)/ },
  { key: 'show', test: /(综艺|真人秀|脱口秀|訪談|访谈)/ },
  { key: 'tv', test: /(剧|劇)/ },
  { key: 'movie', test: /(电影|片)/ }
]

function catOf(name: string): CatKey | null {
  for (const rule of CAT_RULES) if (rule.test.test(name)) return rule.key
  return null
}

interface SiteClass {
  id: string
  pid: string
  name: string
}

const CLASS_LS = 'moviesmx.classes.v1'
const CLASS_TTL = 6 * 60 * 60_000

interface ClassEntry {
  at: number
  types: SiteClass[]
}

const classCache = new Map<string, ClassEntry>()

/** 站点分类表落盘：重启后直接读，省掉一整轮接口往返（首屏快一拍） */
function hydrateClasses(): void {
  if (classCache.size) return
  try {
    const raw = localStorage.getItem(CLASS_LS)
    if (!raw) return
    const db = JSON.parse(raw) as Record<string, ClassEntry>
    for (const id of Object.keys(db)) {
      const e = db[id]
      if (e && Array.isArray(e.types) && e.types.length && Number(e.at)) classCache.set(id, e)
    }
  } catch {
    /* 坏数据当没有 */
  }
}

function saveClasses(): void {
  try {
    const out: Record<string, ClassEntry> = {}
    for (const [id, e] of classCache) if (e.types.length) out[id] = e
    localStorage.setItem(CLASS_LS, JSON.stringify(out))
  } catch {
    /* 配额满了算了，内存里还有 */
  }
}

async function siteClasses(site: Site): Promise<SiteClass[]> {
  hydrateClasses()
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < CLASS_TTL) return hit.types
  try {
    const types = await listClassesAny(site)
    classCache.set(site.id, { at: Date.now(), types })
    if (types.length) saveClasses()
    return types
  } catch {
    // 失败也记一下（内存），免得同一次启动里反复重试拖慢首屏；空的不落盘
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

async function bucketTypes(site: Site, bucket: CatKey): Promise<string[]> {
  const types = await siteClasses(site)
  const picked = new Set<string>()
  for (const t of types) {
    if (isBlockedType(t.name)) continue
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) picked.add(t.id)
  }
  if (!picked.size) {
    for (const t of types) {
      if (isBlockedType(t.name)) continue
      if (catOf(t.name) === bucket) picked.add(t.id)
    }
  }
  return [...picked]
}

const SOFT_WAIT = 3800
const feedSeed = Math.floor(Date.now() / 60000) & 0xffff

function pickFilterTypes(bucket: FilterCat, types: SiteClass[], filter: CatFilter): string[] {
  const usable = types.filter((t) => !isBlockedType(t.name))
  const leaf = usable.filter((t) => catOf(t.name) === bucket && !usable.some((c) => c.pid === t.id))
  const anyBucket = usable.filter((t) => catOf(t.name) === bucket)
  const base = leaf.length ? leaf : anyBucket
  if (filter.genre && filter.genre !== 'all') {
    const byGenre = base.filter((t) => genreTextMatches(t.name, filter.genre as string))
    if (byGenre.length) return byGenre.map((t) => t.id).slice(0, 6)
    const byGenreAll = usable.filter((t) => genreTextMatches(t.name, filter.genre as string))
    if (byGenreAll.length && !base.length) return byGenreAll.map((t) => t.id).slice(0, 6)
  }
  return base.map((t) => t.id).slice(0, 6)
}

/** 筛选时把各站该分类的完整片单拉回来再过滤（不是只过滤当前已加载的一页） */
const FILTER_POOL_TTL = 10 * 60_000
const filterPoolProgress = new Map<string, Vod[]>()
const filterPoolListeners = new Map<string, Set<(pool: Vod[]) => void>>()

function notifyFilterPool(key: string, pool: Vod[]): void {
  filterPoolProgress.set(key, pool)
  const set = filterPoolListeners.get(key)
  if (!set) return
  for (const fn of set) {
    try {
      fn(pool)
    } catch {
      /* 单个监听器异常不影响聚合 */
    }
  }
}

function withSoftTimeout<T>(job: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let done = false
    const timer = window.setTimeout(() => {
      if (!done) {
        done = true
        resolve(fallback)
      }
    }, ms)
    job.then(
      (v) => {
        if (!done) {
          done = true
          window.clearTimeout(timer)
          resolve(v)
        }
      },
      () => {
        if (!done) {
          done = true
          window.clearTimeout(timer)
          resolve(fallback)
        }
      }
    )
  })
}

async function buildFilteredPool(bucket: FilterCat, filter: CatFilter, key: string): Promise<Vod[]> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return []
  filterPoolProgress.delete(key)

  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  const collected: Vod[] = []
  let lastEmit = 0
  let emitTimer = 0
  let finished = false
  const emit = (force = false): void => {
    if (finished) return
    const run = (): void => {
      emitTimer = 0
      lastEmit = Date.now()
      notifyFilterPool(key, collected.slice())
    }
    if (force) {
      if (emitTimer) {
        window.clearTimeout(emitTimer)
        emitTimer = 0
      }
      run()
      return
    }
    if (Date.now() - lastEmit >= 160) {
      run()
      return
    }
    if (!emitTimer) emitTimer = window.setTimeout(run, 160)
  }
  const absorb = (vod: Vod): boolean => {
    if (finished) return false
    if (!vod.pic) return false
    if (isBlockedType(vod.typeName)) return false
    if (!matchCatFilter(vod, filter)) return false
    const ik = `${vod.siteId}-${vod.vodId}`
    if (seenItem.has(ik)) return false
    let nk = nameKey(vod.name)
    if (vod.year) nk += `#${vod.year}`
    if (!nk) return false
    const kept = byName.get(nk)
    if (kept) {
      if (!kept.score && vod.score) kept.score = vod.score
      if (!kept.year && vod.year) kept.year = vod.year
      if (!kept.area && vod.area) kept.area = vod.area
      if (!kept.classes && vod.classes) kept.classes = vod.classes
      if (!kept.typeName && vod.typeName) kept.typeName = vod.typeName
      if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
      seenItem.add(ik)
      return false
    }
    seenItem.add(ik)
    byName.set(nk, vod)
    collected.push(vod)
    return true
  }

  const maxPages = bucket === 'doc' ? 3 : 4
  let stopped = false
  // 每个站独立跑：分类表和片单谁先回来谁先广播，慢站不再卡住整页空白
  const tasks = sites.map(async (site) => {
    let types: SiteClass[] = []
    try {
      types = await withSoftTimeout(siteClasses(site), 4500, [])
    } catch {
      return
    }
    const typeIds = pickFilterTypes(bucket, types, filter)
    const typeList = typeIds.length ? typeIds : ['']
    for (let pg = 1; pg <= maxPages && !stopped; pg++) {
      const lists = await Promise.all(
        typeList.slice(0, 6).map(async (typeId) => {
          try {
            return await cached(`catf:${site.id}:${typeId}:${pg}`, 5 * 60_000, () =>
              withSoftTimeout(listAny(site, pg, typeId || undefined, 6500), 7000, [])
            )
          } catch {
            return [] as Vod[]
          }
        })
      )
      if (stopped) break
      let added = false
      for (const list of lists) {
        for (const vod of list) if (absorb(vod)) added = true
      }
      if (added) emit()
      if (collected.length >= 120) {
        stopped = true
        break
      }
    }
  })
  // 总时限兜底：慢站/脚本源卡住时先把已经汇总到的片单交出去，避免“正在继续汇总”一直挂着
  return new Promise<Vod[]>((resolve) => {
    let holdTimer = 0
    const finish = (): void => {
      if (finished) return
      finished = true
      stopped = true
      window.clearTimeout(holdTimer)
      if (emitTimer) {
        window.clearTimeout(emitTimer)
        emitTimer = 0
      }
      lastEmit = Date.now()
      notifyFilterPool(key, collected.slice())
      resolve(collected)
    }
    holdTimer = window.setTimeout(finish, 9000)
    Promise.all(tasks).then(finish, finish)
  })
}

function sliceFilteredFeed(pool: Vod[], page: number): { items: Vod[]; hasMore: boolean } {
  const start = Math.max(0, page) * 30
  return {
    items: pool.slice(start, start + 30),
    hasMore: pool.length > start + 30
  }
}

async function categoryFilteredFeed(
  bucket: FilterCat,
  page: number,
  filter: CatFilter,
  onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const sig = `${filter.year}|${filter.region}|${filter.genre}`
  const cacheKey = `catfilter:${bucket}:${sig}`
  const hit = cache.get(cacheKey)
  const fresh = Boolean(hit && Date.now() - hit.at < FILTER_POOL_TTL)
  const poolPromise = cached(cacheKey, FILTER_POOL_TTL, () => buildFilteredPool(bucket, filter, cacheKey))
  let listener: ((pool: Vod[]) => void) | null = null
  if (page === 0 && onPartial && !fresh) {
    listener = (pool: Vod[]): void => {
      const feed = sliceFilteredFeed(pool, 0)
      if (feed.items.length) onPartial(feed)
    }
    let set = filterPoolListeners.get(cacheKey)
    if (!set) {
      set = new Set()
      filterPoolListeners.set(cacheKey, set)
    }
    set.add(listener)
    const progress = filterPoolProgress.get(cacheKey)
    if (progress?.length) listener(progress)
  }
  try {
    const pool = await poolPromise
    if (listener) listener(pool)
    return sliceFilteredFeed(pool, page)
  } finally {
    if (listener) {
      const set = filterPoolListeners.get(cacheKey)
      set?.delete(listener)
      if (set && !set.size) filterPoolListeners.delete(cacheKey)
    }
  }
}

export async function categoryFeed(
  bucket: CatKey,
  page = 0,
  onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void,
  rawFilter?: Partial<CatFilter>
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const filter = normalizeCatFilter(rawFilter)
  if ((FILTER_CATS as readonly string[]).includes(bucket) && catFilterActive(filter)) {
    const safePage = Math.max(0, Math.floor(page))
    return categoryFilteredFeed(
      bucket as FilterCat,
      safePage,
      filter,
      safePage === 0 ? onPartial : undefined
    )
  }
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return { items: [], hasMore: false }

  const items: Vod[] = []
  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  let full = false

  const absorb = (value: Vod[]): void => {
    if (value.length >= 15) full = true
    let added = false
    for (const vod of value) {
      if (!vod.pic) continue
      if (isBlockedType(vod.typeName)) continue
      const ik = `${vod.siteId}-${vod.vodId}`
      if (seenItem.has(ik)) continue
      let nk = nameKey(vod.name)
      if (vod.year) nk += `#${vod.year}`
      if (!nk) continue
      const kept = byName.get(nk)
      if (kept) {
        if (!kept.score && vod.score) kept.score = vod.score
        if (!kept.year && vod.year) kept.year = vod.year
        if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
        seenItem.add(ik)
        continue
      }
      seenItem.add(ik)
      byName.set(nk, vod)
      items.push(vod)
      added = true
    }
    if (added && onPartial) onPartial({ items: items.slice(), hasMore: full && page < 60 })
  }

  /*
   * 每个站各走各的：分类表 → 该分类第 N 个细分类 → 片单。
   * 以前要等六个站的分类表全部回来才发片单请求，一个站卡 10 秒整页就跟着等 10 秒。
   * 现在谁先回来先铺谁的片（先到的在前，后来的往后接），慢站不挡快站。
   */
  let started = 0
  let done = 0
  const tasks = sites.map(async (site) => {
    try {
      const types = await bucketTypes(site, bucket)
      if (!types.length) return
      const typeId = types[page % types.length]
      const pg = 1 + Math.floor(page / types.length)
      started++
      try {
        const v = await cached(`cat:${site.id}:${typeId}:${pg}`, 5 * 60_000, () =>
          listAny(site, pg, typeId, 7000)
        )
        if (v.length) absorb(v)
      } finally {
        done++
      }
    } catch {
      /* 单站失败不影响其他站 */
    }
  })
  const allDone = Promise.all(tasks)
  await Promise.race([allDone, new Promise((r) => setTimeout(r, SOFT_WAIT))])
  void allDone
  if (!items.length) await allDone
  // 还有站没回来：后面可能还有货，留着继续往下滚
  if (started > done) full = true
  return { items, hasMore: full && page < 60 }
}

const WARM_CATS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

export async function warmFeeds(onItems?: (list: Vod[]) => void): Promise<void> {
  if (!activeSites().length) return
  await Promise.all(
    WARM_CATS.map(async (cat, i) => {
      if (i > 0) await new Promise((r) => setTimeout(r, i * 350))
      try {
        const res = await categoryFeed(cat, 0)
        if (res.items.length && onItems) onItems(res.items)
      } catch {
        /* 某个分类抽风不影响其它四个 */
      }
    })
  )
}

/* --------------------------------------------------------- 精选好片（名作墙） */

const MIX_KEY = 'moviesmx.mix.v1'
const MIX_TRY_KEY = 'moviesmx.mix.try'
const MIX_TTL = 30 * 60_000
const MIX_DISK_TTL = 24 * 3600_000

function rand32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(arr: T[], seed: number): T[] {
  const rnd = rand32(seed)
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

/** 搜到的片名得对得上片单那一条：只认同名或续集/副标题，别让「燃烧」搜出「燃烧吧！爸爸」 */
function nameHit(found: string, want: string): boolean {
  const a = nameKey(found)
  const b = nameKey(want)
  if (!a || !b) return false
  if (a === b) return true
  const raw = String(found).trim()
  const target = String(want).trim()
  if (!target || !raw.startsWith(target)) return false
  const rest = raw.slice(target.length).trim()
  if (!rest) return true
  return /^([0-9]{1,2}|第[0-9一二三四五六七八九十百]{1,3}[季部集篇]|[：:\-—·（(【\[])/.test(rest)
}

/** 片单去重（原表里有重复片名），并打上原始排名 */
const MIX_POOL = (() => {
  const seen = new Set<string>()
  const out: { name: string; rank: number }[] = []
  for (const it of CURATED) {
    const k = nameKey(it.name)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push({ name: it.name, rank: it.rank ?? 9999 })
  }
  return out
})()

interface MixDisk {
  at: number
  data: Vod[]
}

function readMixDisk(): MixDisk | null {
  try {
    const raw = localStorage.getItem(MIX_KEY)
    if (!raw) return null
    const db = JSON.parse(raw) as Partial<MixDisk>
    if (db && Array.isArray(db.data) && db.data.length && Number(db.at)) {
      return { at: Number(db.at), data: db.data }
    }
  } catch {
    /* 坏数据当没有 */
  }
  return null
}

function writeMixDisk(data: Vod[]): void {
  try {
    localStorage.setItem(MIX_KEY, JSON.stringify({ at: Date.now(), data }))
  } catch {
    /* 配额满了算了 */
  }
}

const mixMem = new Map<string, { at: number; data: Vod[] }>()
let mixRefreshing = false

async function buildMix(
  cap: number,
  salt: number,
  seed: number,
  key: string,
  onPartial?: (list: Vod[]) => void
): Promise<Vod[]> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length || !MIX_POOL.length) return []

  // 候选池按名气排好；多留余量，但搜够 cap 个就停，避免把站点请求量打满
  const want = shuffled(MIX_POOL, seed)
    .slice(0, Math.min(MIX_POOL.length, Math.max(cap * 2, 54)))
    .sort((a, b) => a.rank - b.rank)

  // 平板实测非凡资源搜索响应约 1s 且名作命中率高，但播放 CDN 可能 403，
  // 所以只把它放在搜索第一位抢首屏；其余仍优先能直连播放的站。
  const ffzy = sites.find((s) => s.api.includes('ffzyapi'))
  const useSites = [...(ffzy ? [ffzy] : []), ...sites.filter((s) => s !== ffzy).slice(0, 4)]
  const out: Vod[] = []
  const taken = new Set<string>()
  let emitTimer = 0

  const emit = () => {
    if (!onPartial) return
    if (emitTimer) return
    emitTimer = window.setTimeout(() => {
      emitTimer = 0
      onPartial(out.slice().sort((a, b) => curatedRank(a.name) - curatedRank(b.name)).slice(0, cap))
    }, 60)
  }

  /**
   * 一个片名在 4 个站并行搜，谁先返回匹配结果就用谁。
   * 单站只打 videolist 单接口（searchSiteFast），超时 4.5s 不重试：
   * 4×10 并发约等于搜索页同时请求量，但 30 部名作能在一两批内到齐。
   */
  const pick = (name: string): Promise<void> =>
    new Promise((resolve) => {
      if (out.length >= cap) return resolve()
      let pending = useSites.length
      let settled = false
      const finish = () => {
        pending -= 1
        if (pending <= 0) resolve()
      }
      for (const site of useSites) {
        searchAnyFast(site, name, 4500)
          .then((list) => {
            if (settled) return
            const ok = list.filter((v) => v.pic && v.name && v.vodId)
            const got =
              ok.find((v) => nameKey(v.name) === nameKey(name)) ?? ok.find((v) => nameHit(v.name, name))
            if (!got) return finish()
            settled = true
            const nk = nameKey(got.name)
            if (out.length < cap && !taken.has(nk)) {
              taken.add(nk)
              out.push(got)
              emit()
            }
            resolve()
          })
          .catch(() => {
            if (!settled) finish()
          })
      }
    })

  // 限制同时搜的片名数量，稳稳地 streaming：每搜到一个立刻吐给界面，不等整批
  let cursor = 0
  const CONCURRENCY = 14
  const worker = async (): Promise<void> => {
    while (out.length < cap) {
      const idx = cursor++
      if (idx >= want.length) return
      await pick(want[idx].name)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, want.length) }, () => worker())
  )

  if (emitTimer) {
    window.clearTimeout(emitTimer)
    emitTimer = 0
  }
  out.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
  const result = out.slice(0, cap)
  if (result.length) {
    mixMem.set(key, { at: Date.now(), data: result })
    if (salt === 0) writeMixDisk(result)
  }
  if (onPartial && result.length) onPartial(result)
  return result
}

export async function curatedMixPicks(
  n = 30,
  salt = 0,
  onPartial?: (list: Vod[]) => void
): Promise<Vod[]> {
  const cap = Math.max(1, Math.min(60, n))
  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 37 + salt * 911
  const key = `mix:${cap}:${seed}`

  const mem = mixMem.get(key)
  if (mem && Date.now() - mem.at < MIX_TTL) return mem.data.slice(0, cap)

  // 上次算好的缓存无条件先秒开（哪怕只有几条也比空等强），不够满/过期再后台补
  if (salt === 0) {
    const disk = readMixDisk()
    if (disk && disk.data.length) {
      const age = Date.now() - disk.at
      const valid = disk.data.filter((v) => v && v.pic && v.siteId && v.vodId)
      if (valid.length) {
        mixMem.set(key, { at: Date.now(), data: valid })
        const needMore = valid.length < Math.min(cap, 20) || age >= MIX_DISK_TTL
        let lastTry = 0
        try {
          lastTry = Number(localStorage.getItem(MIX_TRY_KEY) || 0)
        } catch {
          /* ignore */
        }
        if (needMore && !mixRefreshing && Date.now() - lastTry > 15 * 60_000) {
          mixRefreshing = true
          try {
            localStorage.setItem(MIX_TRY_KEY, String(Date.now()))
          } catch {
            /* ignore */
          }
          const base = valid.slice()
          window.setTimeout(() => {
            void buildMix(cap, 0, seed, key, (part) => {
              if (!onPartial) return
              const seen = new Set(base.map((v) => nameKey(v.name)))
              const merged = base.slice()
              for (const v of part) {
                const k = nameKey(v.name)
                if (seen.has(k)) continue
                seen.add(k)
                merged.push(v)
              }
              merged.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
              onPartial(merged.slice(0, cap))
            })
              .catch(() => undefined)
              .finally(() => {
                mixRefreshing = false
              })
          }, 3000)
        }
        return valid.slice(0, cap)
      }
    }
  }

  return buildMix(cap, salt, seed, key, onPartial)
}

/* ------------------------------------------------------------------ 搜索 */

function titleYearTag(name: string): string {
  const m = name.trim().match(/[（(]\s*((?:19|20)\d{2})\s*[)）]\s*$/)
  return m ? m[1] : ''
}

function stripTitleYearTag(name: string): string {
  return name
    .trim()
    .replace(/\s*[（(]\s*(?:19|20)\d{2}\s*[)）]\s*$/, '')
    .trim()
}

export function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】《》〈〉「」『』]/g, '')
    .toLowerCase()
}

/** 搜索词清理：去掉书名号、引号这类标点，避免用户输入《武林外传》时站点搜不到 */
export function cleanSearchKeyword(raw: string): string {
  return raw
    .replace(/[《》〈〉「」『』【】\[\]"“”'‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 脚本源/Emby 返回的文本也可能带 HTML 实体，展示和片名去重前统一清理 */
function cleanVodText(v: Vod): Vod {
  const name = decodeHtmlText(v.name ?? '').replace(/\s+/g, ' ').trim()
  const remarks = decodeHtmlText(v.remarks ?? '').replace(/\s+/g, ' ').trim()
  const typeName = decodeHtmlText(v.typeName ?? '').trim()
  const sub = decodeHtmlText(v.sub ?? '').replace(/\s+/g, ' ').trim()
  if (name === v.name && remarks === v.remarks && typeName === v.typeName && sub === v.sub) return v
  return { ...v, name, remarks, typeName, sub }
}

function bundleOf(all: Vod[]): VodBundle[] {
  // 同一部片的多个站里，把能直连的站排前面，自动换源第一枪就打在能播的站上
  const rank = new Map(activeSites().map((s) => [s.id, rankOf(s.api)]))
  const items = [...all].sort(
    (a, b) => (rank.get(a.siteId) ?? 1) - (rank.get(b.siteId) ?? 1)
  )
  const map = new Map<string, VodBundle>()
  for (const vod of items) {
    const key = nameKey(vod.name)
    if (!key) continue
    const bundle = map.get(key)
    if (!bundle) {
      map.set(key, {
        name: vod.name,
        pic: vod.pic,
        remarks: vod.remarks,
        year: vod.year,
        items: [vod]
      })
    } else {
      if (!bundle.pic) bundle.pic = vod.pic
      bundle.items.push(vod)
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.items.length !== b.items.length) return b.items.length - a.items.length
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/** 搜索相关性：只保留片名/别名/演员/导演里确实包含关键词的条目，防止个别站忽略 wd 返回整页新片 */
function isSearchRelevant(v: Vod, keyword: string): boolean {
  const tokens = keyword
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!tokens.length) return true
  const hay = [v.name, v.sub, v.actor, v.director]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return tokens.every((t) => hay.includes(t))
}

export async function search(
  wd: string,
  onChunk?: (bundles: VodBundle[]) => void
): Promise<VodBundle[]> {
  const keyword = cleanSearchKeyword(wd)
  if (!keyword) return []
  const sites = activeSites()
  const all: Vod[] = []
  const embyJob = (async () => {
    const cfg = getNasConfig()
    if (!cfg.url) return
    try {
      const list = (await embySearch(cfg, keyword)).map(cleanVodText)
      if (list.length) {
        all.push(...list)
        onChunk?.(bundleOf(all))
      }
    } catch {
      /* Emby 离线不影响订阅站搜索 */
    }
  })()
  await Promise.all([
    ...sites.map(async (site) => {
      try {
        const list = (await searchAny(site, keyword)).map(cleanVodText).filter((v) =>
          isSearchRelevant(v, keyword)
        )
        if (list.length) {
          all.push(...list)
          onChunk?.(bundleOf(all))
        }
      } catch {
        /* 单个站点挂了不影响其他 */
      }
    }),
    embyJob
  ])
  return bundleOf(all)
}

const quickCache = new Map<string, { at: number; data: VodBundle[] }>()
const quickInflight = new Map<string, Promise<VodBundle[]>>()

/** 快速搜索：片单/内置条目点开时用来找可用条目，单站最多等 4.2 秒，总时长封顶 4.5 秒。
 *  全量 search 要等所有慢站超时（最坏十几秒），点一张内置卡片会像卡住一样。 */
export function quickSearch(wd: string): Promise<VodBundle[]> {
  const keyword = cleanSearchKeyword(wd)
  if (!keyword) return Promise.resolve([])
  const cacheKey = nameKey(keyword)
  const hit = quickCache.get(cacheKey)
  if (hit && Date.now() - hit.at < 45_000) return Promise.resolve(hit.data)
  const running = quickInflight.get(cacheKey)
  if (running) return running
  const target = nameKey(keyword)
  const job = new Promise<VodBundle[]>((resolve) => {
    const sites = activeSites()
    const embyCfg = getNasConfig()
    const embyOn = Boolean(embyCfg.url && (embyCfg.type === 'emby' || embyCfg.type === 'jellyfin'))
    if (!sites.length && !embyOn) {
      resolve([])
      return
    }
    const all: Vod[] = []
    let left = sites.length + (embyOn ? 1 : 0)
    let done = false
    let timer = 0
    const finish = (): void => {
      if (done) return
      done = true
      if (timer) window.clearTimeout(timer)
      const out = bundleOf(all.slice())
      // 只缓存搜到了的结果；空结果点重试会重新查，不会立刻又被空缓存打回
      if (out.length) {
        if (quickCache.size > 80) quickCache.delete(quickCache.keys().next().value as string)
        quickCache.set(cacheKey, { at: Date.now(), data: out })
      }
      quickInflight.delete(cacheKey)
      resolve(out)
    }
    timer = window.setTimeout(finish, 4500)
    if (embyOn) {
      embySearch(embyCfg, keyword)
        .then((raw) => {
          const list = raw.map(cleanVodText).filter((v) => isSearchRelevant(v, keyword))
          if (list.length) {
            all.push(...list)
            if (list.some((v) => nameKey(v.name) === target)) finish()
          }
        })
        .catch(() => undefined)
        .finally(() => {
          left -= 1
          if (left <= 0) finish()
        })
    }
    for (const site of sites) {
      searchAnyFast(site, keyword, 4200)
        .then((raw) => {
          const list = raw.map(cleanVodText).filter((v) => isSearchRelevant(v, keyword))
          if (list.length) {
            all.push(...list)
            // 任意站已经返回同名条目就立刻交卷，不再等卡死的站点拖满 4.5 秒
            if (list.some((v) => nameKey(v.name) === target)) finish()
          }
        })
        .catch(() => undefined)
        .finally(() => {
          left -= 1
          if (left <= 0) finish()
        })
    }
  })
  quickInflight.set(cacheKey, job)
  return job
}

/* ------------------------------------------------------------ 详情 / 播放 */

/** 等一组候选里第一个真正带选集的详情，其余结果丢弃即可 */
function firstWithLines(jobs: Promise<VodDetail | null>[]): Promise<VodDetail | null> {
  if (!jobs.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = jobs.length
    let done = false
    for (const job of jobs) {
      job.then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            done = true
            resolve(d)
            return
          }
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        }
      )
    }
  })
}

/** 当前源拿不到选集时，按片名并行问所有站点，谁先搜到同名条目并返回选集就用谁（不等慢站） */
function fallbackDetail(name: string, skipSiteId: string, skipVodId: string): Promise<VodDetail | null> {
  const clean = name.trim()
  if (!clean) return Promise.resolve(null)
  const key = nameKey(clean)
  const sites = activeSites()
  if (!sites.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = sites.length
    let done = false
    const finish = (d: VodDetail | null): void => {
      if (done) return
      done = true
      resolve(d)
    }
    for (const site of sites) {
      const run = async (): Promise<VodDetail | null> => {
        const list = await searchAny(site, clean, 3500, 0)
        const matches = list
          .filter((v) => {
            if (v.siteId === skipSiteId && v.vodId === skipVodId) return false
            const nk = nameKey(v.name)
            return nk === key || nk.includes(key) || key.includes(nk)
          })
          .sort((a, b) => {
            const ae = nameKey(a.name) === key ? 0 : 1
            const be = nameKey(b.name) === key ? 0 : 1
            return ae - be
          })
        if (!matches.length) return null
        const jobs = matches.slice(0, 2).map((v) => detailAny(site, v.vodId).catch(() => null))
        return firstWithLines(jobs)
      }
      run().then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            finish(d)
            return
          }
          left -= 1
          if (left === 0) finish(null)
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) finish(null)
        }
      )
    }
  })
}

export async function detail(siteId: string, vodId: string, hintName = '', force = false): Promise<VodDetail | null> {
  if (siteId === 'emby') return embyDetail(getNasConfig(), vodId)
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  const key = `detail:${siteId}:${vodId}`
  const ttl = 5 * 60_000
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < ttl) {
    const old = hit.data as VodDetail | null
    if (old?.lines?.length) return old
    cache.delete(key)
  }

  const load = async (): Promise<VodDetail | null> => {
    let first: VodDetail | null = null
    let firstErr: unknown = null
    try {
      first = await detailAny(site, vodId)
    } catch (e) {
      firstErr = e
    }
    if (first?.lines?.some((l) => l.episodes?.length)) return first

    const name = first?.name || hintName
    const jobs: Promise<VodDetail | null>[] = []
    if (first) {
      // 同一个站点换一种接口参数再问一次（有的采集站只对 videolist 返回选集）
      jobs.push(detailAny(site, vodId, 'videolist').catch(() => null))
    } else {
      // 源站超时/报错：稍等重试一次，同时拿片名去其它站兜底
      jobs.push(
        new Promise<VodDetail | null>((resolve) => {
          window.setTimeout(() => {
            detailAny(site, vodId).then(resolve, () => resolve(null))
          }, 350)
        })
      )
    }
    if (name) jobs.push(fallbackDetail(name, siteId, vodId))
    const alt = await firstWithLines(jobs)
    if (alt?.lines?.some((l) => l.episodes?.length)) return alt
    if (first) return first
    throw firstErr ?? new Error('站点没返回选集')
  }

  const running = inflight.get(key)
  let data: VodDetail | null
  if (running) {
    data = (await running) as VodDetail
  } else {
    const job = load()
    inflight.set(key, job)
    try {
      data = await job
    } finally {
      inflight.delete(key)
    }
  }
  if (data?.lines?.length) cache.set(key, { at: Date.now(), data })
  return data
}

export async function playPayload(siteId: string, vodId: string, hintName = ''): Promise<PlayPayload> {
  if (siteId === 'emby') {
    try {
      const vod = await detail('emby', vodId, hintName)
      if (!vod) return { detail: null, others: [], error: 'Emby 没返回这部影片' }
      return { detail: vod, others: [] }
    } catch (e) {
      return { detail: null, others: [], error: String((e as Error)?.message || 'Emby 连接失败') }
    }
  }
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  let vod: VodDetail | null = null
  try {
    vod = await detail(siteId, vodId, hintName)
  } catch (e) {
    return { detail: null, others: [], error: String((e as Error)?.message || '片源没响应') }
  }
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  const realSite = activeSites().find((s) => s.id === vod.siteId) || site
  return { detail: vod, others: [], siteApi: realSite.api }
}

export async function otherSources(siteId: string, vodId: string, name: string): Promise<Vod[]> {
  if (siteId === 'emby') return []
  const clean = name.trim()
  if (!clean) return []
  const sites = activeSites()
  if (!sites.length) return []
  const target = nameKey(clean)
  const targetBase = nameKey(stripTitleYearTag(clean))
  const targetYear = titleYearTag(clean)
  const searchName = stripTitleYearTag(clean) || clean
  const found: Vod[] = []
  // 换片源需要搜“目前所有片源”：不能走 quickSearch（它命中一个同名就提前结束），
  // 这里并行问全部启用站点，单站封顶 6 秒、总时长封顶 7 秒，避免慢站拖死界面。
  await new Promise<void>((resolve) => {
    let left = sites.length
    let done = false
    let timer = 0
    const finish = (): void => {
      if (done) return
      done = true
      if (timer) window.clearTimeout(timer)
      resolve()
    }
    timer = window.setTimeout(finish, 7000)
    for (const site of sites) {
      searchAnyFast(site, searchName, 6000)
        .then((raw) => {
          if (done) return
          const exact = raw.map(cleanVodText).filter((v) => {
            if (nameKey(v.name) === target) return true
            // 「罗小黑战记（2011）」这类片名带年份的，允许按基础片名匹配同年份/剧集源，
            // 但年份明确不同（如 2019 电影版）或只标正片不标集数的不能混进来
            if (!targetYear) return false
            const vn = v.name ?? ''
            if (nameKey(stripTitleYearTag(vn)) !== targetBase) return false
            const vy = String(v.year ?? '').trim() || titleYearTag(vn)
            if (vy && vy !== targetYear) return false
            if (!vy && !/集|更新|完结/.test(v.remarks ?? '')) return false
            return true
          })
          if (exact.length) found.push(...exact)
        })
        .catch(() => undefined)
        .finally(() => {
          left -= 1
          if (left <= 0) finish()
        })
    }
  })
  const seen = new Set<string>()
  const out: Vod[] = []
  for (const v of found) {
    if (v.siteId === siteId && v.vodId === vodId) continue
    const key = `${v.siteId}|${v.vodId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
  }
  return out
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  for (const item of libStore.get().history) {
    const key = nameKey(item.name)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { key, name: item.name, pic: item.pic, items: [item] })
    } else if (!g.pic) {
      g.pic = item.pic
      g.items.push(item)
    } else {
      g.items.push(item)
    }
  }
  const list = [...groups.values()]
  for (const g of list) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return list.sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))
}

export function recordHistory(item: HistoryItem): HistoryItem[] {
  // 正在追的剧看到了新的集数：同步推进“已看”，首页/追剧页的红点能立刻消掉
  if (item.epIndex >= 0) {
    followsStore.update((list) =>
      list.map((f) => {
        if (f.siteId !== item.siteId || f.vodId !== item.vodId) return f
        const ep = item.epIndex + 1
        if (ep <= f.seenCount) return f
        const latest = Math.max(f.latestCount, ep)
        return {
          ...f,
          seenCount: ep,
          // 已经看到最新一集：红点自动消掉
          readCount: ep >= f.latestCount ? Math.max(f.readCount ?? 0, latest) : f.readCount,
          latestCount: latest
        }
      })
    )
  }
  // 私密观看模式：进度只写隐私空间，不进普通历史 / 继续观看
  if (isPrivateModeActive()) {
    recordPrivateHistory({ ...item, updatedAt: Date.now() })
    return libStore.get().history
  }
  return libStore.update((lib) => {
    const rest = lib.history.filter(
      (h) =>
        !(
          h.siteId === item.siteId &&
          h.vodId === item.vodId &&
          h.lineIndex === item.lineIndex &&
          h.epIndex === item.epIndex
        )
    )
    return { ...lib, history: [{ ...item, updatedAt: Date.now() }, ...rest].slice(0, 300) }
  }).history
}

export function removeHistory(siteId: string, vodId: string): HistoryItem[] {
  return libStore.update((lib) => ({
    ...lib,
    history: lib.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId))
  })).history
}

export function clearHistory(): void {
  libStore.update((lib) => ({ ...lib, history: [] }))
}

export function favorites(): FavoriteItem[] {
  return [...libStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addFavorite(item: FavoriteItem): FavoriteItem[] {
  // 隐私观看模式：收藏只进隐私空间，不污染普通收藏列表
  if (isPrivateModeActive()) {
    addPrivateFavorite(item)
    return favorites()
  }
  libStore.update((lib) => ({
    ...lib,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...lib.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return favorites()
}

export function removeFavorite(siteId: string, vodId: string): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: lib.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  return favorites()
}

/* ------------------------------------------------------------------ 直播 */

export async function live(refresh = false): Promise<LiveGroup[]> {
  const key = 'live:all'
  if (refresh) cache.delete(key)
  return cached(key, 30 * 60_000, async () => {
    const sources = subsStore
      .get()
      .filter((s) => s.enabled)
      .flatMap((s) => s.live)
    const groups: LiveGroup[] = []
    // 内置央视补充源放最前面：同名频道优先走这两年被验证可播的直链
    if (PRESET_CCTV.length) {
      groups.push({
        name: '内置源·央视频道',
        channels: PRESET_CCTV.map((c) => ({ ...c }))
      })
    }
    for (const src of sources) {
      try {
        const parsed = await loadLive(src.url)
        for (const g of parsed) groups.push({ name: `${src.name}·${g.name}`, channels: g.channels })
      } catch {
        /* 单个直播源挂掉不影响别的 */
      }
    }
    return groups
  })
}

/* -------------------------------------------------------------- 首次启动 */

/** 没有任何订阅时，落一条内置源 */
export function seedPreset(): void {
  if (subsStore.get().length > 0) return
  const stamp = Date.now()
  subsStore.set([
    {
      id: newId('sub'),
      name: '内置源 · 公开采集站',
      url: '',
      enabled: true,
      sites: PRESET_SITES.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}

/**
 * 工程版专属内置猫源：只有构建期通过 .internal-sources.json 注入了地址才生效。
 * 公共发布构建里 __INTERNAL_CATPAW_URL__ 恒为空字符串，不会创建这个订阅。
 */
/** 启动时把已保存订阅里被关闭的猫源 B 站短视频/课堂子源归位为关闭 */
export function enforceBlockedCatPawSites(): void {
  const current = subsStore.get()
  const next = normalizeBlockedCatPawSubs(current)
  if (next !== current) subsStore.set(next)
}

export async function ensureInternalCatPaw(): Promise<void> {
  enforceBlockedCatPawSites()
  const url = typeof __INTERNAL_CATPAW_URL__ === 'string' ? __INTERNAL_CATPAW_URL__ : ''
  if (!url) return
  const existing = subsStore.get().find((s) => s.url === url)
  if (existing) {
    if (existing.enabled && existing.sites.length === 0) {
      try {
        await syncSub(existing.id)
      } catch {
        /* 错误已写入订阅，后续手动同步或下次启动会重试 */
      }
    }
    return
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: '内置猫源 · 工程版',
    url,
    enabled: true,
    sites: [],
    live: [],
    syncedAt: stamp,
    sourceType: 'catpaw'
  }
  subsStore.update((list) => (list.some((s) => s.url === url) ? list : [...list, sub]))
  try {
    await syncSub(sub.id)
  } catch {
    /* syncSub 已把错误写进订阅，下次启动或手动同步会重试 */
  }
}


