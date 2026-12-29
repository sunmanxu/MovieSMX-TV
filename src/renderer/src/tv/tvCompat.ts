/**
 * 老款 Android TV 的系统 WebView 可能停留在 Chrome 83：
 * flex gap 在该版本里虽然能解析样式但完全不会产生间距。
 *
 * 这里只做一次能力检测并在 html 上挂 `.no-flex-gap`，
 * 具体的间距兜底全部写在 tv.css 的静态 `html.no-flex-gap` 规则里。
 * 之前运行时逐节点 MutationObserver + getComputedStyle + 内联 margin 写入
 * 会在每次切页/卡片虚拟化时扫描成百上千个节点，是遥控切页卡顿的主要来源之一；
 * 静态 CSS 规则由样式引擎直接计算，零 JS 运行成本。
 */
function supportsFlexGap(): boolean {
  const box = document.createElement('div')
  box.style.cssText = 'position:absolute;visibility:hidden;display:flex;gap:10px;width:40px;height:2px'
  const a = document.createElement('span')
  const b = document.createElement('span')
  a.style.cssText = 'display:block;width:10px;height:2px;flex:none'
  b.style.cssText = 'display:block;width:10px;height:2px;flex:none'
  box.append(a, b)
  document.body.appendChild(box)
  const ok = b.getBoundingClientRect().left - a.getBoundingClientRect().right > 1
  box.remove()
  return ok
}

export function installTvCompat(): void {
  if (supportsFlexGap()) return
  document.documentElement.classList.add('no-flex-gap')
}