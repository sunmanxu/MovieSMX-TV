export interface LocalPlaybackTask {
  id: string
  epName: string
  url: string
  hls: boolean
  startAt: number
}

export interface LocalPlaybackState {
  key: string
  name: string
  pic: string
  siteId: string
  vodId: string
  tasks: LocalPlaybackTask[]
}

const KEY = 'mx.localPlay.v1'

export function saveLocalPlayback(state: LocalPlaybackState): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
}

export function readLocalPlayback(): LocalPlaybackState | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const obj = JSON.parse(raw) as LocalPlaybackState
    if (!obj || !Array.isArray(obj.tasks) || !obj.tasks.length) return null
    return obj
  } catch {
    return null
  }
}
