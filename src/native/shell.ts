import { Capacitor, registerPlugin } from '@capacitor/core'

/** 下载进度（原生侧每 180ms 推一次，total 可能为 0 表示服务端没给长度） */
export interface ApkProgress {
  received: number
  total: number
  percent: number
}

interface ShellListenerHandle {
  remove: () => Promise<void>
}

/** 原生壳层（ShellPlugin.java）：沉浸全屏 + App 内更新 */
interface ShellPluginApi {
  setImmersive(options: { on: boolean }): Promise<void>
  canInstall(): Promise<{ granted: boolean }>
  requestInstallPermission(): Promise<void>
  download(options: {
    url: string
    fileName: string
    /** 换源重下时清掉半截文件，避免接在别的源的残包后面 */
    reset?: boolean
  }): Promise<{ path: string; size: number }>
  cancelDownload(): Promise<void>
  install(options: { path: string }): Promise<void>
  cachedApk(): Promise<{ path: string; size: number; name?: string }>
  addListener(event: 'progress', cb: (p: ApkProgress) => void): Promise<ShellListenerHandle>
  removeAllListeners(): Promise<void>
}

const Shell = registerPlugin<ShellPluginApi>('Shell')

export const isNative = Capacitor.isNativePlatform()

/** 收起 / 恢复系统栏（状态栏 + 任务栏 / 手势条）。非原生环境直接跳过 */
export async function setImmersive(on: boolean): Promise<void> {
  if (!isNative) return
  try {
    await Shell.setImmersive({ on })
  } catch (err) {
    console.warn('[shell] setImmersive failed', err)
  }
}

/** 是否已允许本应用安装 APK */
export async function canInstall(): Promise<boolean> {
  if (!isNative) return false
  try {
    const r = await Shell.canInstall()
    return Boolean(r.granted)
  } catch {
    return false
  }
}

/** 跳系统「安装未知应用」授权页 */
export async function requestInstallPermission(): Promise<void> {
  if (!isNative) return
  try {
    await Shell.requestInstallPermission()
  } catch (err) {
    console.warn('[shell] requestInstallPermission failed', err)
  }
}

/** App 内下载 APK（支持断点续传），onProgress 回调进度 */
export async function downloadApk(
  url: string,
  fileName: string,
  onProgress?: (p: ApkProgress) => void,
  reset = false
): Promise<{ path: string; size: number }> {
  let h: ShellListenerHandle | null = null
  try {
    if (onProgress) {
      h = await Shell.addListener('progress', (p) => onProgress(p))
    }
    return await Shell.download({ url, fileName, reset })
  } finally {
    if (h) {
      try {
        await h.remove()
      } catch {
        /* 忽略 */
      }
    }
  }
}

export async function cancelDownload(): Promise<void> {
  if (!isNative) return
  try {
    await Shell.cancelDownload()
  } catch {
    /* 忽略 */
  }
}

/** 拉起系统安装器 */
export async function installApk(path: string): Promise<void> {
  await Shell.install({ path })
}

/** 查缓存里有没有已下好的安装包 */
export async function cachedApk(): Promise<{ path: string; size: number; name?: string }> {
  if (!isNative) return { path: '', size: 0 }
  try {
    return await Shell.cachedApk()
  } catch {
    return { path: '', size: 0 }
  }
}
