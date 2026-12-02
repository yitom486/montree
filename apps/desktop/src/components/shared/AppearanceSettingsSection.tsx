import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Eye, ImagePlus, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { useEditorUiStore } from '@/stores/editor-ui-store'
import {
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  getThemePreset,
  type ThemePreset,
  type ThemePresetId,
} from '@/lib/editor/theme-presets'
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_FIT_OPTIONS,
  BACKGROUND_OPACITY_MAX,
  BACKGROUND_OPACITY_MIN,
  BUILTIN_BACKGROUND_PRESETS,
  resolveBackgroundLayerStyle,
  type AppBackgroundFit,
  type AppBackgroundPresetId,
} from '@/lib/editor/app-background'
import {
  clearCustomBackgroundImage,
  getCachedCustomBackground,
  loadCustomBackgroundImage,
  saveCustomBackgroundImage,
  subscribeCustomBackground,
  type StoredCustomBackground,
} from '@/lib/editor/background-image-store'
import { toast } from 'sonner'
import { OptionButtons, SettingRow, ToggleSwitch } from './SettingsPrimitives'

function ThemeSwatches({ swatches }: { swatches: readonly [string, string, string] }) {
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {swatches.map((color, idx) => (
        <span
          key={idx}
          className="size-3 rounded-full border border-black/15 dark:border-white/20"
          style={{ backgroundColor: color }}
        />
      ))}
    </span>
  )
}

function ThemeMenuItem({ preset }: { preset: ThemePreset }) {
  return (
    <DropdownMenuRadioItem value={preset.id} className="flex items-center gap-2.5 py-2 text-xs">
      <ThemeSwatches swatches={preset.swatches} />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-foreground">{preset.name}</div>
        <div className="truncate text-[11px] text-muted-foreground">{preset.description}</div>
      </div>
    </DropdownMenuRadioItem>
  )
}

function setSettingsPeek(active: boolean) {
  if (typeof document === 'undefined') return
  if (active) {
    document.documentElement.dataset.settingsBgPeek = 'true'
  } else {
    delete document.documentElement.dataset.settingsBgPeek
  }
}

export function AppearanceSettingsSection() {
  const theme = useEditorUiStore((s) => s.theme)
  const themePreset = useEditorUiStore((s) => s.themePreset)
  const setThemePreset = useEditorUiStore((s) => s.setThemePreset)
  const background = useEditorUiStore((s) => s.background)
  const setBackground = useEditorUiStore((s) => s.setBackground)
  const resetBackground = useEditorUiStore((s) => s.resetBackground)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [customRecord, setCustomRecord] = useState<StoredCustomBackground | null>(
    () => getCachedCustomBackground(),
  )

  useEffect(() => {
    let active = true
    void loadCustomBackgroundImage().then((rec) => {
      if (active) setCustomRecord(rec)
    })
    const unsubscribe = subscribeCustomBackground(() => {
      setCustomRecord(getCachedCustomBackground())
    })
    return () => {
      active = false
      unsubscribe()
      setSettingsPeek(false)
    }
  }, [])

  const activePreset = getThemePreset(themePreset)
  const previewStyle = resolveBackgroundLayerStyle(
    background,
    theme,
    customRecord?.dataUrl ?? null,
  )

  const opacityPercent = Math.round(background.opacity * 100)
  const minPercent = Math.round(BACKGROUND_OPACITY_MIN * 100)
  const maxPercent = Math.round(BACKGROUND_OPACITY_MAX * 100)

  const handleSelectPreset = (nextPreset: AppBackgroundPresetId) => {
    if (nextPreset === 'custom' && !customRecord) {
      fileInputRef.current?.click()
      return
    }
    setBackground({ preset: nextPreset })
  }

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const saved = await saveCustomBackgroundImage(file)
      setBackground({ preset: 'custom', customImageName: saved.name })
      toast.success(`已启用背景图片：${saved.name}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载图片失败')
    }
  }

  const handleClearCustom = async () => {
    await clearCustomBackgroundImage()
    if (background.preset === 'custom') {
      setBackground({ preset: 'none', customImageName: undefined })
    } else {
      setBackground({ customImageName: undefined })
    }
    toast.message('已清除自定义背景图片')
  }

  return (
    <div className="space-y-4">
      <section>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">主题配色</h3>
        <SettingRow
          title="外观主题"
          description="内置多套浅色与暗夜经典色板，切换即时生效并自动适配编辑器、预览与阅读区。"
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="外观主题"
                className="min-w-48 justify-between gap-2.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ThemeSwatches swatches={activePreset.swatches} />
                  <span className="truncate font-medium">{activePreset.name}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {activePreset.appearance === 'dark' ? '深色' : '浅色'}
                  </span>
                </span>
                <ChevronDown className="size-3.5 shrink-0 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={themePreset}
                onValueChange={(value) => setThemePreset(value as ThemePresetId)}
              >
                <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                  浅色主题
                </DropdownMenuLabel>
                {LIGHT_THEME_PRESETS.map((preset) => (
                  <ThemeMenuItem key={preset.id} preset={preset} />
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                  深色主题
                </DropdownMenuLabel>
                {DARK_THEME_PRESETS.map((preset) => (
                  <ThemeMenuItem key={preset.id} preset={preset} />
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </SettingRow>
      </section>

      <Separator />

      <section>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            窗口背景
          </h3>
          {background.preset !== 'none' ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 gap-1 text-[11px] text-muted-foreground"
              onClick={() => {
                resetBackground()
                toast.message('已恢复默认无背景')
              }}
            >
              <RotateCcw className="size-3" />
              恢复默认
            </Button>
          ) : null}
        </div>

        <SettingRow
          title="背景样式"
          description="内置氛围背景或上传本地图片，滑动调节参数时实时生效，无需重启。"
        >
          <OptionButtons<AppBackgroundPresetId>
            value={background.preset}
            options={BUILTIN_BACKGROUND_PRESETS.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            onChange={handleSelectPreset}
          />
        </SettingRow>

        <input
          ref={fileInputRef}
          type="file"
          aria-label="上传自定义背景图片"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        {background.preset === 'custom' || customRecord ? (
          <SettingRow
            title="本地背景图片"
            description={
              customRecord
                ? `当前已加载：${customRecord.name}（保存在本地应用存储，上限 12 MB）`
                : '支持 PNG / JPG / WebP / GIF / AVIF，图片仅保存在本机。'
            }
          >
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="gap-1"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="size-3.5" />
                {customRecord ? '更换图片…' : '选择图片…'}
              </Button>
              {customRecord ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="gap-1 text-muted-foreground hover:text-destructive"
                  onClick={() => void handleClearCustom()}
                >
                  <Trash2 className="size-3.5" />
                  清除
                </Button>
              ) : null}
            </div>
          </SettingRow>
        ) : null}

        {background.preset !== 'none' ? (
          <div className="mt-2 space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                实时效果预览（参数逐帧生效）
              </span>
              <button
                type="button"
                onPointerDown={() => setSettingsPeek(true)}
                onPointerUp={() => setSettingsPeek(false)}
                onPointerLeave={() => setSettingsPeek(false)}
                onPointerCancel={() => setSettingsPeek(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground shadow-2xs transition-colors hover:bg-muted select-none"
                title="按住临时半隐设置弹窗，直接观察背后真实主界面"
              >
                <Eye className="size-3" />
                按住透视主界面
              </button>
            </div>

            <div
              className="relative flex h-24 w-full overflow-hidden rounded-lg border border-border/70 shadow-2xs"
              style={{
                backgroundColor: activePreset.cssVars['--theme-background'],
                color: activePreset.cssVars['--foreground'],
              }}
            >
              {previewStyle ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={previewStyle}
                />
              ) : null}
              <div
                className="relative z-10 flex w-24 shrink-0 flex-col gap-1.5 border-r p-2.5"
                style={{
                  borderColor: activePreset.cssVars['--border'],
                  backgroundColor: `color-mix(in srgb, ${activePreset.cssVars['--theme-sidebar']} 48%, transparent)`,
                }}
              >
                <div className="h-2 w-12 rounded-full bg-current opacity-55" />
                <div className="h-1.5 w-16 rounded-full bg-current opacity-25" />
                <div className="h-1.5 w-14 rounded-full bg-current opacity-25" />
              </div>
              <div
                className="relative z-10 flex min-w-0 flex-1 flex-col justify-between p-2.5"
                style={{
                  backgroundColor: `color-mix(in srgb, ${activePreset.cssVars['--theme-editor']} 28%, transparent)`,
                }}
              >
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold">
                    {activePreset.name} · 文字清晰度示例
                  </div>
                  <div className="text-[10px] opacity-75">
                    正文对比度、侧栏层级与强调按钮保持可辨识。
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: activePreset.cssVars['--primary'],
                      color: activePreset.cssVars['--primary-foreground'],
                    }}
                  >
                    主强调色
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between gap-4">
                <label
                  htmlFor="bg-opacity-slider"
                  className="text-xs font-medium text-foreground"
                >
                  背景透明度
                </label>
                <div className="flex items-center gap-2.5">
                  <input
                    id="bg-opacity-slider"
                    aria-label="背景透明度"
                    type="range"
                    min={minPercent}
                    max={maxPercent}
                    step={1}
                    value={opacityPercent}
                    onChange={(e) => setBackground({ opacity: Number(e.target.value) / 100 })}
                    className="h-1.5 w-36 cursor-pointer accent-primary"
                  />
                  <span className="w-9 text-right font-mono text-xs text-muted-foreground">
                    {opacityPercent}%
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4">
                <label
                  htmlFor="bg-blur-slider"
                  className="text-xs font-medium text-foreground"
                >
                  背景模糊度
                </label>
                <div className="flex items-center gap-2.5">
                  <input
                    id="bg-blur-slider"
                    aria-label="背景模糊度"
                    type="range"
                    min={BACKGROUND_BLUR_MIN}
                    max={BACKGROUND_BLUR_MAX}
                    step={1}
                    value={background.blur}
                    onChange={(e) => setBackground({ blur: Number(e.target.value) })}
                    className="h-1.5 w-36 cursor-pointer accent-primary"
                  />
                  <span className="w-9 text-right font-mono text-xs text-muted-foreground">
                    {background.blur}px
                  </span>
                </div>
              </div>
            </div>

            {background.preset === 'custom' ? (
              <SettingRow
                title="图片铺排方式"
                description="「右下角立绘」模式适合在右下角展示半身立绘或徽章而不挡正文。"
              >
                <OptionButtons<AppBackgroundFit>
                  value={background.fit}
                  options={[...BACKGROUND_FIT_OPTIONS]}
                  onChange={(fit) => setBackground({ fit })}
                />
              </SettingRow>
            ) : null}

            <SettingRow
              title="作用于阅读区正文"
              description="默认随窗口背景一同透出至网页与电子书正文；若使用高对比壁纸时希望正文保持纯色纸面，可关闭此项。"
            >
              <ToggleSwitch
                checked={background.applyToReader}
                onChange={(applyToReader) => setBackground({ applyToReader })}
                label="作用于阅读区正文"
              />
            </SettingRow>
          </div>
        ) : null}
      </section>
    </div>
  )
}
