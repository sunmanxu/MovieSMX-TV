import type { ReleaseItem, UpdateInfo } from '@shared/types'
import { httpJson } from './http'
import { isTvEdition } from './localPorts'

/**
 * 从 GitHub 查最新版本（公开仓库，匿名 API 即可，60 次/小时够用）。
 *
 * 版本来源优先级：
 * 1. 最新 Release 的 tag（发版标准做法：打 tag + 建 Release，正文写更新说明、附 APK）
 * 2. 没有 Release 时退回最新 tag
 * 3. 都没有 → 视为已最新
 *
 * 融合版查 MovieSMX-Android，TV 版查 MovieSMX-TV。TV 版拆了 32/64 位两个包，
 * 默认给 32 位（armeabi-v7a），同时把 64 位地址一起带回，安装失败时可直接换包。
 */
const PHONE_REPO = 'sunmanxu/MovieSMX-Android'
const TV_REPO = 'sunmanxu/MovieSMX-TV'

function repoName(): string {
  return isTvEdition() ? TV_REPO : PHONE_REPO
}

function apiBase(): string {
  return `https://api.github.com/repos/${repoName()}`
}

/** 手机 / 平板 UpdateDialog 仍在用的常量（指向融合版仓库） */
export const RELEASES_URL = `https://github.com/${PHONE_REPO}/releases/latest`

/** 当前设备对应仓库的 Release 页面 */
export function releasesUrl(): string {
  return `https://github.com/${repoName()}/releases/latest`
}

/** 差分包最多占完整包的 55%，再大就直接下完整包，别为了差几分钱多一套合成风险 */
export const PATCH_MAX_RATIO = 0.55

/** 版本号转数字数组：v1.2.3 → [1,2,3] */
function parseVer(v: string): number[] {
  return String(v)
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((x) => parseInt(x, 10) || 0)
}

/** 比较版本：a>b 返回 1，相等 0，a<b 返回 -1 */
export function cmpVer(a: string, b: string): number {
  const A = parseVer(a)
  const B = parseVer(b)
  const n = Math.max(A.length, B.length)
  for (let i = 0; i < n; i++) {
    const d = (A[i] ?? 0) - (B[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

type Res = { reachable: boolean; data: unknown }

async function getJson(url: string, ms = 9000): Promise<Res> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!r.ok) return { reachable: true, data: null }
    return { reachable: true, data: await r.json() }
  } catch {
    return { reachable: false, data: null }
  } finally {
    clearTimeout(timer)
  }
}

interface GhAsset {
  name?: string
  browser_download_url?: string
  size?: number
}
interface GhRelease {
  tag_name?: string
  body?: string
  published_at?: string
  assets?: GhAsset[]
}
interface GhTag {
  name?: string
}

interface PickedApks {
  main?: GhAsset
  a32?: GhAsset
  a64?: GhAsset
}

/** 从 Release 附件里挑 APK：TV 版按 ABI 分开挑，默认 32 位，64 位留给安装失败的兜底 */
function pickApks(assets: GhAsset[], tv: boolean): PickedApks {
  const apks = assets.filter((a) => /\.apk$/i.test(String(a.name ?? '')))
  if (!tv) return { main: apks[0] }
  const is32 = (n: string): boolean => /(armeabi-v7a|armv7|v7a)/i.test(n)
  const is64 = (n: string): boolean => /(arm64-v8a|arm64|aarch64|v8a)/i.test(n)
  const a32 = apks.find((a) => is32(String(a.name ?? '')))
  const a64 = apks.find((a) => is64(String(a.name ?? '')))
  const universal = apks.find(
    (a) => !is32(String(a.name ?? '')) && !is64(String(a.name ?? ''))
  )
  return {
    main: a32 ?? universal ?? a64,
    a32: a32 ?? universal,
    a64: a64 ?? universal
  }
}

/** 全部历史版本（维护诊断页用） */
export async function listReleases(): Promise<ReleaseItem[]> {
  try {
    const list = await httpJson<any[]>(`${apiBase()}/releases?per_page=30`, {
      timeout: 12000,
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!Array.isArray(list)) return []
    const tv = isTvEdition()
    return list.map((r) => {
      const assets: GhAsset[] = Array.isArray(r.assets) ? r.assets : []
      const apk = pickApks(assets, tv).main
      return {
        tag: String(r.tag_name ?? ''),
        name: String(r.name ?? r.tag_name ?? ''),
        publishedAt: String(r.published_at ?? ''),
        notes: String(r.body ?? ''),
        url: String(r.html_url ?? ''),
        apkName: apk?.name,
        apkUrl: apk?.browser_download_url,
        size: Number(apk?.size ?? 0) || undefined
      }
    })
  } catch {
    return []
  }
}

export async function checkUpdate(current: string): Promise<UpdateInfo> {
  const cur = String(current || '0.1.0').replace(/^v/i, '')
  const tv = isTvEdition()
  const api = apiBase()

  const rel = await getJson(`${api}/releases/latest`)
  const r = rel.data as GhRelease | null
  if (r && r.tag_name) {
    const latest = String(r.tag_name).replace(/^v/i, '')
    const assets = r.assets ?? []
    const picked = pickApks(assets, tv)
    const asset = picked.main
    const patchName = `MovieSMX-Android-v${cur}-to-v${latest}.patch`.toLowerCase()
    const patch = tv ? undefined : assets.find((a) => String(a.name ?? '').toLowerCase() === patchName)
    const fullSize = Number(asset?.size ?? 0) || 0
    const patchSize = Number(patch?.size ?? 0) || 0
    const usePatch =
      !!patch?.browser_download_url &&
      patchSize > 0 &&
      fullSize > 0 &&
      patchSize < fullSize * PATCH_MAX_RATIO
    const info: UpdateInfo = {
      ok: true,
      current: cur,
      latest,
      hasUpdate: cmpVer(latest, cur) > 0,
      notes: r.body ?? '',
      publishedAt: r.published_at ?? '',
      assetName: asset?.name,
      assetUrl: asset?.browser_download_url,
      size: asset?.size,
      patchName: usePatch ? patch?.name : undefined,
      patchUrl: usePatch ? patch?.browser_download_url : undefined,
      patchSize: usePatch ? patchSize : undefined
    }
    if (tv) {
      info.arch32Name = picked.a32?.name
      info.arch32Url = picked.a32?.browser_download_url
      info.arch32Size = picked.a32?.size
      info.arch64Name = picked.a64?.name
      info.arch64Url = picked.a64?.browser_download_url
      info.arch64Size = picked.a64?.size
    }
    return info
  }

  const tg = await getJson(`${api}/tags`)
  const list = Array.isArray(tg.data) ? (tg.data as GhTag[]) : []
  const names = list
    .map((t) => String(t.name ?? ''))
    .filter((n) => /^v?\d+\.\d+/.test(n))
    .sort((a, b) => cmpVer(b, a))
  if (names.length) {
    const latest = names[0].replace(/^v/i, '')
    return { ok: true, current: cur, latest, hasUpdate: cmpVer(latest, cur) > 0 }
  }

  // 两个接口都没答复 = 网络不通；答复了但没数据 = 仓库还没发过版
  if (!rel.reachable && !tg.reachable) {
    return { ok: false, current: cur, error: '连不上 GitHub' }
  }
  return { ok: true, current: cur, hasUpdate: false }
}
