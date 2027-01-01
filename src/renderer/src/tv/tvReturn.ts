/**
 * TV 播放页返回来源记录：
 * - 进入播放页前最后停留的非播放页面（首页 / 详情 / 历史 / 下载等）；
 * - 播放页点返回时记下目标，若浏览器历史退到了别的片子或旧页面，
 *   TvLayout 会在离开播放页后立刻用目标页替换纠正。
 */
let lastNonPlayer = '/'
let exitTarget: string | null = null

export function isPlayerPath(path: string): boolean {
  return /^\/(play\/|local-play\/|live\/play|direct$)/.test(path)
}

export function rememberNonPlayerPath(path: string): void {
  if (isPlayerPath(path)) return
  lastNonPlayer = path || '/'
}

export function getLastNonPlayerPath(): string {
  return lastNonPlayer || '/'
}

export function markPlayerExitTarget(target: string): void {
  exitTarget = target || '/'
}

export function consumePlayerExitTarget(): string | null {
  const t = exitTarget
  exitTarget = null
  return t
}
