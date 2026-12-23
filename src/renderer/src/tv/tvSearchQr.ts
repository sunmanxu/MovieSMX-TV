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

interface TvSearchQrNativePlugin {
  start: (options: { current: string; recent: string[] }) => Promise<TvSearchQrStartResult>
  stop: () => Promise<{ ok: boolean }>
  addListener: (
    eventName: 'keyword',
    listener: (event: TvSearchQrKeywordEvent) => void
  ) => Promise<{ remove: () => Promise<void> }>
}

const NativeTvSearchQr = registerPlugin<TvSearchQrNativePlugin>('TvSearchQr')

/** TV 搜索页扫码输入：原生开局域网临时页，返回手机可访问的 URL */
export async function startTvSearchQr(current: string, recent: string[]): Promise<TvSearchQrStartResult> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: '当前环境不支持手机扫码输入' }
  }
  try {
    return await NativeTvSearchQr.start({ current, recent })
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