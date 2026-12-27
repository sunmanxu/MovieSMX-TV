/**
 * TVBox 生态里常见的订阅配置包装解码：
 * - 8 位字母数字 + `**` + Base64（图片隐写）
 * - 2403 / 2423 十六进制 + AES-128-CBC
 * - 纯 Base64 / 纯十六进制
 * - URL 带 key= 的十六进制 + AES-128-ECB
 * 解出来不像 JSON/XML/M3U 就原样返回，避免误伤正常文本。
 *
 * WebView 没有 Node 的 crypto / Buffer，这里用纯 TS 实现 AES-128 + PKCS7，
 * 与桌面端 configDecode.ts 的行为保持一致。
 */

function looksLikeConfigText(text: string): boolean {
  const t = text.replace(/^\uFEFF/, '').trim()
  if (!t) return false
  return t.startsWith('{') || t.startsWith('[') || t.startsWith('<') || /^#EXTM3U/i.test(t)
}

function pad16(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length > 16) return trimmed.slice(0, 16)
  return trimmed + '0'.repeat(16 - trimmed.length)
}

const utf8Decoder = new TextDecoder('utf-8')
const utf8Encoder = new TextEncoder()

function utf8Decode(bytes: Uint8Array): string {
  try {
    return utf8Decoder.decode(bytes)
  } catch {
    return ''
  }
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '').replace(/^0x/i, '')
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return new Uint8Array(0)
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

function base64ToBytes(input: string): Uint8Array {
  let s = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function tryBase64(input: string): string {
  const clean = input.replace(/\s+/g, '')
  if (clean.length < 8 || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return ''
  try {
    return utf8Decode(base64ToBytes(clean))
  } catch {
    return ''
  }
}

function tryHex(input: string): string {
  const clean = input.replace(/\s+/g, '').replace(/^0x/i, '')
  if (clean.length < 8 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return ''
  try {
    return utf8Decode(hexToBytes(clean))
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------ AES-128 */

const SBOX = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
]

const INV_SBOX = (() => {
  const out = new Uint8Array(256)
  for (let i = 0; i < 256; i++) out[SBOX[i]] = i
  return out
})()

function xtime(a: number): number {
  return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff
}

function mul(a: number, b: number): number {
  let p = 0
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a
    const hi = a & 0x80
    a = (a << 1) & 0xff
    if (hi) a ^= 0x1b
    b >>= 1
  }
  return p
}

function expandKey(key: Uint8Array): Uint8Array[] {
  const rk: number[] = new Array(176)
  for (let i = 0; i < 16; i++) rk[i] = key[i]
  const rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]
  for (let i = 16, r = 0; i < 176; i += 4) {
    let t0 = rk[i - 4]
    let t1 = rk[i - 3]
    let t2 = rk[i - 2]
    let t3 = rk[i - 1]
    if (i % 16 === 0) {
      const tmp = t0
      t0 = SBOX[t1] ^ rcon[r++]
      t1 = SBOX[t2]
      t2 = SBOX[t3]
      t3 = SBOX[tmp]
    }
    rk[i] = rk[i - 16] ^ t0
    rk[i + 1] = rk[i - 15] ^ t1
    rk[i + 2] = rk[i - 14] ^ t2
    rk[i + 3] = rk[i - 13] ^ t3
  }
  const roundKeys: Uint8Array[] = []
  for (let r = 0; r < 11; r++) roundKeys.push(Uint8Array.from(rk.slice(r * 16, r * 16 + 16)))
  return roundKeys
}

function decryptBlock(block: Uint8Array, rk: Uint8Array[]): Uint8Array {
  const s = new Uint8Array(block)
  const addKey = (round: number): void => {
    const k = rk[round]
    for (let i = 0; i < 16; i++) s[i] ^= k[i]
  }
  const invShiftRows = (): void => {
    // state 以列主序存放：s[r + 4*c]
    const t = new Uint8Array(16)
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        t[r + 4 * c] = s[r + 4 * ((c - r + 4) % 4)]
      }
    }
    s.set(t)
  }
  const invSubBytes = (): void => {
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]]
  }
  const invMixColumns = (): void => {
    for (let c = 0; c < 4; c++) {
      const i = c * 4
      const a0 = s[i]
      const a1 = s[i + 1]
      const a2 = s[i + 2]
      const a3 = s[i + 3]
      s[i] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9)
      s[i + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13)
      s[i + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11)
      s[i + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14)
    }
  }
  addKey(10)
  for (let round = 9; round >= 1; round--) {
    invShiftRows()
    invSubBytes()
    addKey(round)
    invMixColumns()
  }
  invShiftRows()
  invSubBytes()
  addKey(0)
  return s
}

function unpadPkcs7(bytes: Uint8Array): Uint8Array | null {
  if (!bytes.length || bytes.length % 16 !== 0) return null
  const pad = bytes[bytes.length - 1]
  if (pad < 1 || pad > 16 || pad > bytes.length) return null
  for (let i = bytes.length - pad; i < bytes.length; i++) if (bytes[i] !== pad) return null
  return bytes.slice(0, bytes.length - pad)
}

function decryptRaw(mode: 'cbc' | 'ecb', cipher: Uint8Array, keyStr: string, ivStr?: string): string {
  if (!cipher.length || cipher.length % 16 !== 0) return ''
  const keyBytes = utf8Encoder.encode(pad16(keyStr))
  if (keyBytes.length !== 16) return ''
  const rk = expandKey(keyBytes)
  const ivBytes = mode === 'cbc' ? utf8Encoder.encode(pad16(ivStr ?? '')) : new Uint8Array(16)
  if (mode === 'cbc' && ivBytes.length !== 16) return ''
  const out = new Uint8Array(cipher.length)
  let prev: Uint8Array = ivBytes
  for (let off = 0; off < cipher.length; off += 16) {
    const block = cipher.subarray(off, off + 16)
    const plain = decryptBlock(block, rk)
    for (let i = 0; i < 16; i++) out[off + i] = plain[i] ^ (mode === 'cbc' ? prev[i] : 0)
    prev = block
  }
  const unpadded = unpadPkcs7(out)
  if (!unpadded) return ''
  return utf8Decode(unpadded)
}

function decryptCbc(hex: string, key: string, iv: string): string {
  try {
    return decryptRaw('cbc', hexToBytes(hex), key, iv)
  } catch {
    return ''
  }
}

function decryptEcb(hex: string, key: string): string {
  try {
    return decryptRaw('ecb', hexToBytes(hex), key)
  } catch {
    return ''
  }
}

/** TVBox / 猫影视 2423 包装：16 进制字符串里解码出来的明文以 `$#key#$` 开头和分隔，末尾 13 字节是 IV */
function decrypt2423(content: string): string {
  const hex = content.trim().toLowerCase()
  if (!/^2423[0-9a-f]+$/.test(hex)) return ''
  const keyEndMarker = hex.indexOf('2324')
  if (keyEndMarker < 0) return ''
  const dataStart = keyEndMarker + 4
  const dataEnd = hex.length - 26
  if (dataEnd <= dataStart) return ''
  const dataHex = hex.slice(dataStart, dataEnd)
  try {
    const decoded = utf8Decode(hexToBytes(hex)).toLowerCase()
    const keyStart = decoded.indexOf('$#')
    const keyEnd = decoded.indexOf('#$')
    if (keyStart < 0 || keyEnd <= keyStart) return ''
    const key = decoded.slice(keyStart + 2, keyEnd)
    const iv = decoded.slice(decoded.length - 13)
    return decryptCbc(dataHex, key, iv)
  } catch {
    return ''
  }
}

function decodeHiddenMarker(input: string): string {
  // 图片隐写常见形式：8 位随机字符 + `**` + Base64；二进制图片里前面的字节直接跳过。
  const m = input.match(/[A-Za-z0-9]{8}\*\*/)
  if (!m || m.index === undefined) return ''
  const rest = input.slice(m.index + m[0].length)
  const run = rest.match(/[A-Za-z0-9+/=_-]{8,}/)?.[0] || ''
  for (const payload of [run, rest]) {
    if (!payload) continue
    const decoded = tryBase64(payload)
    if (looksLikeConfigText(decoded)) return decoded
  }
  return ''
}

function decodeDataUrl(input: string): string {
  const m = input.match(/^data:[^;]+;base64,([\s\S]+)$/i)
  if (!m) return ''
  try {
    const binary = atob(m[1].replace(/\s+/g, ''))
    const hidden = decodeHiddenMarker(binary)
    if (hidden) return hidden
    return looksLikeConfigText(binary) ? binary : ''
  } catch {
    return ''
  }
}

function configKeyFromUrl(sourceUrl?: string): string {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return ''
  try {
    const u = new URL(sourceUrl)
    return u.searchParams.get('key') || u.searchParams.get('configKey') || u.searchParams.get('k') || ''
  } catch {
    return ''
  }
}

export function decodeConfigPayload(raw: string, sourceUrl?: string): string {
  const body = raw.replace(/^\uFEFF/, '').trim()
  if (!body || looksLikeConfigText(body)) return body

  const hidden = decodeHiddenMarker(body)
  if (hidden) return hidden

  const dataUrl = decodeDataUrl(body)
  if (dataUrl) return dataUrl

  if (/^2423[0-9a-fA-F]+$/i.test(body)) {
    const dec = decrypt2423(body)
    if (looksLikeConfigText(dec)) return dec
  }

  const key = configKeyFromUrl(sourceUrl)
  if (key && /^[0-9a-fA-F]+$/.test(body.replace(/\s+/g, '')) && body.replace(/\s+/g, '').length % 2 === 0) {
    const dec = decryptEcb(body.replace(/\s+/g, ''), key)
    if (looksLikeConfigText(dec)) return dec
  }

  const b64 = tryBase64(body)
  if (looksLikeConfigText(b64)) return b64

  const hex = tryHex(body)
  if (looksLikeConfigText(hex)) return hex
  return body
}

/** 暴露给自测脚本/单元验证的底层工具 */
export function decodeBase64Text(input: string): string {
  return tryBase64(input)
}

export function decodeHexText(input: string): string {
  return tryHex(input)
}