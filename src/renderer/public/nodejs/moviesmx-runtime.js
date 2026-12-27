import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
/*
 * 老款 Android TV 内置 libnode 的 V8 在并发 GC + 弹幕多源并发请求时会触发
 * 「Check failed: separate_gc_phases && young_gc_while_full_gc_ implies SWEEPING」闪退。
 * 启动 danmu_api 之前关掉分阶段/并发 GC，优先保证电视端播放页稳定。
 */
try {
  const v8 = require('node:v8')
  for (const flag of ['--no-separate-gc-phases', '--no-concurrent-marking', '--no-concurrent-sweeping']) {
    try {
      v8.setFlagsFromString(flag)
    } catch (err) {
      console.warn(`[v8-flag] ${flag} 未生效: ${err && err.message ? err.message : err}`)
    }
  }
  console.log('[v8-flag] GC 稳定性参数已应用')
} catch (err) {
  console.warn('[v8-flag] 设置失败', err)
}
await import('./danmu_api/server.js')
require('./moviesmx-runtime.cjs')
