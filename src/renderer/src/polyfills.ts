/**
 * 老 WebView 垫片（电视盒子专用）。
 *
 * 本机电视实测 WebView 83，比 Vite 按 chrome83 生成的目标还缺几个 DOM/BOM 方法，
 * 缺了就是整个播放页白屏报错（`f.replaceChildren is not a function` 就是这么来的）。
 * 这里只补「按规范能直接退化实现」的那几个，不改语言层面的语法。
 *
 * 这段是给运行时补的，不是给类型系统补的，所以统一走 any 断言，
 * 免得 tsconfig 的 lib 目标跟着抬版本。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const E = Element.prototype as any

/* Element.replaceChildren：Chrome 86 才进标准，Artplayer 用它重建控制条 */
if (typeof E.replaceChildren !== 'function') {
  E.replaceChildren = function (this: Element, ...nodes: (Node | string)[]) {
    while (this.firstChild) this.removeChild(this.firstChild)
    if (nodes.length) this.append(...nodes)
  }
}

const S = String.prototype as any

/* String.replaceAll：Chrome 85 */
if (typeof S.replaceAll !== 'function') {
  S.replaceAll = function (this: string, search: string | RegExp, repl: string): string {
    if (search instanceof RegExp) {
      if (!search.global) throw new TypeError('replaceAll 的 RegExp 必须带 g 标志')
      return this.replace(search, repl)
    }
    return this.split(search as string).join(repl)
  }
}

/* Array.prototype.at / String.prototype.at：Chrome 92 */
if (typeof (Array.prototype as any).at !== 'function') {
  ;(Array.prototype as any).at = function (this: any[], i: number) {
    const n = Math.trunc(i) || 0
    return this[n < 0 ? this.length + n : n]
  }
  S.at = function (this: string, i: number) {
    const s = String(this)
    const n = Math.trunc(i) || 0
    return s[n < 0 ? s.length + n : n]
  }
}

/* Object.hasOwn：Chrome 93 */
if (typeof (Object as any).hasOwn !== 'function') {
  ;(Object as any).hasOwn = (o: object, k: string | number | symbol) =>
    Object.prototype.hasOwnProperty.call(o, k)
}

/* structuredClone：Chrome 98，拿 JSON 顶一下（我们的数据都是纯 JSON） */
if (typeof (globalThis as any).structuredClone !== 'function') {
  ;(globalThis as any).structuredClone = (v: unknown) => JSON.parse(JSON.stringify(v))
}

export {}
