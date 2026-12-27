/**
 * 本机内置 Node 服务端口。
 *
 * 融合版和 TV 版会同时装在同一台设备上（平板模拟 TV 时尤其常见），
 * 两个 APK 若都监听 9421/9422 会互相占端口并导致后启动的进程退出。
 * TV 版在 MainActivity 里通过环境变量改用 9521/9522，这里保持同一套偏移。
 */
export function isTvEdition(): boolean {
  try {
    return (window as unknown as { __SMX_TV?: boolean }).__SMX_TV === true
  } catch {
    return false
  }
}

export function localNativePort(unifiedPort: number): number {
  return isTvEdition() ? unifiedPort + 100 : unifiedPort
}

export function localDanmakuBase(): string {
  return `http://127.0.0.1:${localNativePort(9421)}/87654321`
}

export function localRuntimeBase(): string {
  return `http://127.0.0.1:${localNativePort(9422)}`
}