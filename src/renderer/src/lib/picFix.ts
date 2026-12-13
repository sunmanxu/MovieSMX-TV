/**
 * 封面补图：站点把老片的图删了、或者图床换了地址，卡片上就只剩一个字。
 * 同一部片别的站往往还留着图，所以这里失败时去同名片源里捞几张备用。
 *
 * 一部件只试一次：同一张坏图反复搜会让每个分类页都变慢。
 * 另外整屏一起挂的时候（图床被整域名掐断就是这样），几十张卡会同时去问好几个站，
 * 电视上直接就卡住——所以这里压并发：最多同时问 3 个，多的排队。
 */
const tried = new Set<string>()
const cache = new Map<string, string[]>()
const MAX_PAR = 3

let running = 0
const queue: Array<() => void> = []

function acquire(): Promise<void> {
  if (running < MAX_PAR) {
    running += 1
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    queue.push(() => {
      running += 1
      resolve()
    })
  })
}

function release(): void {
  running -= 1
  const next = queue.shift()
  if (next) next()
}

export async function altPics(name: string, siteId: string, vodId: string): Promise<string[]> {
  const key = name.trim()
  if (!key) return []
  const hit = cache.get(key)
  if (hit) return hit
  if (tried.has(key)) return []
  tried.add(key)
  await acquire()
  try {
    const list = await window.api.others(siteId, vodId, key)
    const out: string[] = []
    for (const v of list) {
      const p = (v.pic ?? '').trim()
      if (p && !out.includes(p)) out.push(p)
      if (out.length >= 3) break
    }
    cache.set(key, out)
    return out
  } catch {
    /* 搜不到就算了，还有本地海报 */
    return []
  } finally {
    release()
  }
}
