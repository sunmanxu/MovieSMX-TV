#!/usr/bin/env node
/**
 * 构建后裁剪 www/nodejs 里的 Node 运行时资源，减小 APK 体积。
 *
 * 只删除不会被运行时加载的文件：
 * - source map / TypeScript 源码与类型声明 / 文档 / 测试示例
 * - opencc-js 未使用的 umd、esm 整套构建（danmu_api 只走 exports 的 esm-lib）
 * - web-streams-polyfill 只保留 fetch-blob 兜底用的 ponyfill.es2018.js
 * - zod 只保留运行需要的 v4 编译产物（去掉 src、v3）
 *
 * 用法：node scripts/trim-nodejs.mjs [目录，默认 www/nodejs]
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = resolve(process.argv[2] || join(root, 'www', 'nodejs'))

if (!existsSync(target)) {
  console.warn(`[trim-nodejs] 目录不存在，跳过：${target}`)
  process.exit(0)
}

const dropExt = ['.map', '.d.ts', '.d.cts', '.d.mts', '.ts', '.cts', '.mts', '.md', '.markdown']
const dropDirs = new Set(['.github', '.bin', 'docs', 'doc', 'test', 'tests', 'example', 'examples', 'benchmark', 'benchmarks'])

let removedFiles = 0
let removedBytes = 0

function remove(path) {
  try {
    const st = statSync(path)
    if (st.isDirectory()) {
      rmSync(path, { recursive: true, force: true })
      removedFiles += 1
    } else {
      removedFiles += 1
      removedBytes += st.size
      rmSync(path, { force: true })
    }
  } catch {
    /* 忽略单个文件错误 */
  }
}

function walk(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) {
      if (dropDirs.has(ent.name)) {
        remove(full)
        continue
      }
      walk(full)
      continue
    }
    const lower = ent.name.toLowerCase()
    if (dropExt.some((ext) => lower.endsWith(ext))) remove(full)
  }
}

walk(target)

const nm = join(target, 'node_modules')

// opencc-js：zh-util.js 只 import "opencc-js/core|dict/*|to/*"，走的是 dist/esm-lib
for (const p of [
  'dist/umd',
  'dist/esm',
  'types',
  'LICENSES'
]) {
  const full = join(nm, 'opencc-js', p)
  if (existsSync(full)) remove(full)
}

// web-streams-polyfill：只有 fetch-blob/streams.cjs 在 ReadableStream 缺失时兜底 require
const wsp = join(nm, 'web-streams-polyfill')
if (existsSync(wsp)) {
  for (const ent of readdirSync(wsp)) {
    if (ent === 'package.json' || ent === 'LICENSE' || ent === 'dist') continue
    remove(join(wsp, ent))
  }
  const dist = join(wsp, 'dist')
  if (existsSync(dist)) {
    for (const ent of readdirSync(dist)) {
      if (ent === 'ponyfill.es2018.js') continue
      remove(join(dist, ent))
    }
  }
}

// zod：入口只走 v4 编译产物（index.js -> v4/classic/external.js，需要 v4/locales）
for (const p of ['src', 'v3', 'mini', 'v4-mini']) {
  const full = join(nm, 'zod', p)
  if (existsSync(full)) remove(full)
}

console.log(`[trim-nodejs] 已裁剪 ${target}：删除 ${removedFiles} 项，约 ${(removedBytes / 1024 / 1024).toFixed(2)} MB`)