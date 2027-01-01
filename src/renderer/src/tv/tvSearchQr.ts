import { Capacitor, registerPlugin } from '@capacitor/core'

export interface TvSearchQrStartResult {
  ok: boolean
  url?: string
  port?: number
  expiresAt?: number
  error?: string
}

export interface TvSearchQrKeywordEvent {
  keyword: string
  action: 'search' | 'sync' | 'clear'
  submit?: boolean
}

export interface TvSettingsQrValues {
  tmdbKey: string
  subUrl: string
  subName: string
  embyUrl: string
  embyUser: string
  embyPass: string
  embyKey: string
}

export interface TvSettingsQrEvent {
  tmdbKey: string
  subUrl: string
  subName: string
  addedSub: boolean
  embyUrl: string
  embyUser: string
  embyPass: string
  embyKey: string
}

interface TvSearchQrNativePlugin {
  start: (options: {
    current?: string
    recent?: string[]
    mode?: 'search' | 'settings'
    settings?: TvSettingsQrValues
  }) => Promise<TvSearchQrStartResult>
  stop: () => Promise<{ ok: boolean }>
  addListener(
    eventName: 'keyword',
    listener: (event: TvSearchQrKeywordEvent) => void
  ): Promise<{ remove: () => Promise<void> }>
  addListener(
    eventName: 'settings',
    listener: (event: TvSettingsQrEvent) => void
  ): Promise<{ remove: () => Promise<void> }>
}

const NativeTvSearchQr = registerPlugin<TvSearchQrNativePlugin>('TvSearchQr')

/** TV 搜索页扫码输入：原生开局域网临时页，返回手机可访问的 URL */
export async function startTvSearchQr(current: string, recent: string[]): Promise<TvSearchQrStartResult> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: '当前环境不支持手机扫码输入' }
  }
  try {
    return await NativeTvSearchQr.start({ current, recent, mode: 'search' })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '扫码服务启动失败' }
  }
}

/** TV 设置页扫码输入：手机同一页填写 TMDB Key、订阅地址与名称，提交后回传电视 */
export async function startTvSettingsQr(settings: TvSettingsQrValues): Promise<TvSearchQrStartResult> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: '当前环境不支持手机扫码输入' }
  }
  try {
    return await NativeTvSearchQr.start({ mode: 'settings', settings })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '扫码服务启动失败' }
  }
}

export async function stopTvSearchQr(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await NativeTvSearchQr.stop()
  } catch {
    /* ignore */
  }
}

export async function onTvSearchQrKeyword(
  listener: (event: TvSearchQrKeywordEvent) => void
): Promise<{ remove: () => Promise<void> } | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    return await NativeTvSearchQr.addListener('keyword', listener)
  } catch {
    return null
  }
}

export async function onTvSearchQrSettings(
  listener: (event: TvSettingsQrEvent) => void
): Promise<{ remove: () => Promise<void> } | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    return await NativeTvSearchQr.addListener('settings', listener)
  } catch {
    return null
  }
}