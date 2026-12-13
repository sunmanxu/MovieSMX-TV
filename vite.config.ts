import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  root: 'src/renderer',
  base: './',
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@native': resolve('src/native')
    }
  },
  plugins: [react()],
  build: {
    outDir: resolve('www'),
    emptyOutDir: true,
    // 电视盒子 WebView 版本普遍偏老（本机电视实测 WebView 83），构建产物按 chrome83 降级，
    // 别让可选链 / 类字段这类新语法直接白屏。再老（低于 70）就在启动时提示升级 WebView。
    target: 'chrome83'
  }
})
