import { useRef, useState } from 'react'
import { useStore, updateSettings, toast } from '@/store'
import { BG_ARTS, readImageAsDataUrl, resolveBgColor, resolveBgPresetId } from '@/lib/theme'


const MAX_CUSTOM_COLORS = 5
const BG_BASE = { id: 'black', label: '黑色', color: '#0b0d10' }
const ACCENT_BASE = { id: 'blue', label: '星蓝', color: '#3b82f6' }

function normalizePalette(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const c = String(item || '').trim().toLowerCase()
    if (/^#[0-9a-f]{6}$/.test(c) && !out.includes(c)) out.push(c)
    if (out.length >= MAX_CUSTOM_COLORS) break
  }
  return out
}

function CustomSwatch({
  color,
  active,
  label,
  onPick,
  onDelete
}: {
  color: string
  active: boolean
  label: string
  onPick: () => void
  onDelete: () => void
}): JSX.Element {
  const name = `${label} ${color.toUpperCase()}`
  return (
    <span
      className="look-swatch-wrap"
      onContextMenu={(e) => {
        e.preventDefault()
        onDelete()
      }}
    >
      <button
        type="button"
        className={`look-swatch look-swatch-custom${active ? ' on' : ''}`}
        style={{ background: color }}
        title={`${name}，右键可删除`}
        aria-label={name}
        onClick={onPick}
      />
      <button
        type="button"
        className="look-swatch-del"
        title="删除这个颜色"
        aria-label={`删除${name}`}
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
      >
        −
      </button>
    </span>
  )
}

function Slider({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
  onCommit
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
  onCommit?: () => void
}): JSX.Element {
  const pct = ((value - min) / (max - min)) * 100
  return (
    <div className="look-slider-row">
      <div className="look-slider-head">
        <span>{label}</span>
        <span className="look-slider-val">
          {value}
          {unit}
        </span>
      </div>
      <input
        className="look-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--pct' as string]: `${pct}%` }}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onTouchEnd={onCommit}
      />
      {hint ? <div className="look-slider-hint">{hint}</div> : null}
    </div>
  )
}

export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const bgColor = resolveBgColor(settings)
  const bgPresetId = resolveBgPresetId(settings)
  const accentNow = (settings.accent || '#3b82f6').toLowerCase()
  const bgColors = normalizePalette(settings.customBgColors)
  const accentColors = normalizePalette(settings.customAccentColors)

  const patch = (p: Parameters<typeof updateSettings>[0]): void => updateSettings(p)

  const addBgColor = (raw: string): void => {
    const c = raw.toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(c)) return
    if (!bgColors.includes(c) && bgColors.length >= MAX_CUSTOM_COLORS) {
      toast('背景色最多添加 5 个')
      return
    }
    patch({
      customBgColors: bgColors.includes(c) ? bgColors : [...bgColors, c],
      bgColor: c,
      bgPreset: 'custom',
      pureBlack: false
    })
  }

  const removeBgColor = (c: string): void => {
    const active = bgPresetId === 'custom' && bgColor.toLowerCase() === c
    patch({
      customBgColors: bgColors.filter((x) => x !== c),
      ...(active ? { bgPreset: 'black', bgColor: '#0b0d10', pureBlack: false } : {})
    })
  }

  const addAccentColor = (raw: string): void => {
    const c = raw.toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(c)) return
    if (!accentColors.includes(c) && accentColors.length >= MAX_CUSTOM_COLORS) {
      toast('主题色最多添加 5 个')
      return
    }
    patch({
      customAccentColors: accentColors.includes(c) ? accentColors : [...accentColors, c],
      accent: c
    })
  }

  const removeAccentColor = (c: string): void => {
    const active = accentNow === c
    patch({
      customAccentColors: accentColors.filter((x) => x !== c),
      ...(active ? { accent: ACCENT_BASE.color } : {})
    })
  }

  const onPickBg = async (file: File | null | undefined): Promise<void> => {
    if (!file) return
    setBusy(true)
    try {
      const data = await readImageAsDataUrl(file)
      patch({ customBg: data, customBgOn: true, bgImage: '' })
      toast('自定义底图已应用')
    } catch (e) {
      toast((e as Error)?.message || '图片读取失败')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="look-panel">
      <div className="look-color-line">
        <div className="look-color-group">
          <div className="look-label">背景色</div>
          <div className="look-swatches">
            <button
              type="button"
              className={`look-swatch${bgPresetId === BG_BASE.id ? ' on' : ''}`}
              title={BG_BASE.label}
              aria-label={BG_BASE.label}
              style={{ background: BG_BASE.color }}
              onClick={() => patch({ bgPreset: BG_BASE.id, pureBlack: false })}
            />
            {bgColors.map((c) => (
              <CustomSwatch
                key={c}
                color={c}
                active={bgPresetId === 'custom' && bgColor.toLowerCase() === c}
                label="背景色"
                onPick={() => patch({ bgColor: c, bgPreset: 'custom', pureBlack: false })}
                onDelete={() => removeBgColor(c)}
              />
            ))}
            <label
              className={`look-swatch look-swatch-add${bgColors.length >= MAX_CUSTOM_COLORS ? ' is-disabled' : ''}`}
              title={bgColors.length >= MAX_CUSTOM_COLORS ? '背景色最多添加 5 个' : '添加背景色'}
              aria-label="添加背景色"
            >
              <span aria-hidden="true">＋</span>
              <input
                type="color"
                className="look-color-native"
                aria-label="选择背景色"
                defaultValue="#0b0d10"
                disabled={bgColors.length >= MAX_CUSTOM_COLORS}
                onChange={(e) => {
                  const picked = e.target.value
                  addBgColor(picked)
                  e.target.value = '#0b0d10'
                }}
              />
            </label>
          </div>
        </div>

        <div className="look-color-group">
          <div className="look-label">主题色</div>
          <div className="look-swatches">
            <button
              type="button"
              className={`look-swatch${accentNow === ACCENT_BASE.color ? ' on' : ''}`}
              title={ACCENT_BASE.label}
              aria-label={ACCENT_BASE.label}
              style={{ background: ACCENT_BASE.color }}
              onClick={() => patch({ accent: ACCENT_BASE.color })}
            />
            {accentColors.map((c) => (
              <CustomSwatch
                key={c}
                color={c}
                active={accentNow === c}
                label="主题色"
                onPick={() => patch({ accent: c })}
                onDelete={() => removeAccentColor(c)}
              />
            ))}
            <label
              className={`look-swatch look-swatch-add${accentColors.length >= MAX_CUSTOM_COLORS ? ' is-disabled' : ''}`}
              title={accentColors.length >= MAX_CUSTOM_COLORS ? '主题色最多添加 5 个' : '添加主题色'}
              aria-label="添加主题色"
            >
              <span aria-hidden="true">＋</span>
              <input
                type="color"
                className="look-color-native"
                aria-label="选择主题色"
                defaultValue="#3b82f6"
                disabled={accentColors.length >= MAX_CUSTOM_COLORS}
                onChange={(e) => {
                  const picked = e.target.value
                  addAccentColor(picked)
                  e.target.value = '#3b82f6'
                }}
              />
            </label>
          </div>
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">内置底图</div>
        <div className="look-values">
          <div className="look-arts">
            {BG_ARTS.map((art) => (
              <button
                key={art.id || 'none'}
                type="button"
                className={`look-art${(settings.bgImage || '') === art.id && !(settings.customBgOn && settings.customBg) ? ' on' : ''}${
                  art.id ? '' : ' is-none'
                }`}
                onClick={() =>
                  patch({ bgImage: art.id, customBgOn: false, pureBlack: false })
                }
              >
                <span className="look-art-thumb" style={{ backgroundImage: art.css }} />
                <span>{art.label}</span>
              </button>
            ))}
          </div>
          {settings.liteMode || settings.ultraLite ? (
            <div className="look-lite-tip">精简模式已开启：底图可正常预览和选择，但需关闭精简模式后才会实际显示在界面上。</div>
          ) : null}
          <div className="look-custom-bg">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? <span className="spin" /> : null} 选择自定义底图
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => void onPickBg(e.target.files?.[0])}
            />
            {settings.customBg ? (
              <>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.customBgOn !== false}
                  className={`switch${settings.customBgOn !== false ? ' on' : ''}`}
                  title={settings.customBgOn !== false ? '关闭自定义底图（保留图片）' : '启用自定义底图'}
                  onClick={() => patch({ customBgOn: !settings.customBgOn })}
                >
                  <span />
                </button>
                <span className="muted">{settings.customBgOn !== false ? '自定义底图使用中' : '自定义底图已关闭'}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => patch({ customBg: '', customBgOn: false })}
                >
                  清除
                </button>
              </>
            ) : (
              <span className="muted">可选一张本地图片，自动压缩后保存</span>
            )}
          </div>
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">底图效果</div>
        <div className="look-values look-sliders">
          <Slider
            label="底图强度"
            value={settings.bgStrength ?? 35}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ bgStrength: v })}
          />
          <Slider
            label="背景模糊"
            value={settings.bgBlur ?? 10}
            min={0}
            max={30}
            unit="px"
            onChange={(v) => patch({ bgBlur: v })}
          />
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">画面</div>
        <div className="look-values look-sliders">
          <Slider
            label="全局亮度"
            hint="0 = 纯黑，50 = 默认，100 = 最亮"
            value={settings.brightness ?? 50}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ brightness: v })}
          />
          <Slider
            label="全局对比度"
            hint="-100 = 最柔和，0 = 默认，+100 = 最锐利"
            value={settings.contrast ?? 0}
            min={-100}
            max={100}
            onChange={(v) => patch({ contrast: v })}
          />
          <Slider
            label="文字亮度"
            hint="0 = 最暗，50 = 默认，100 = 最亮；浅色背景自动反转"
            value={settings.textBrightness ?? 50}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ textBrightness: v })}
          />
        </div>
      </div>

      <div className="look-foot">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            patch({
              bgPreset: 'black',
              bgColor: '#0b0d10',
              bgImage: '',
              customBgOn: false,
              bgStrength: 35,
              bgBlur: 10,
              brightness: 50,
              contrast: 0,
              textBrightness: 50,
              pureBlack: false,
              accent: '#3b82f6'
            })
          }
        >
          恢复默认外观
        </button>
        <span className="muted">修改立即生效，并作为后续版本默认值保存</span>
      </div>
    </div>
  )
}

