import { defineConfig, presetWind3 } from 'unocss'

/**
 * 设计令牌的唯一来源。
 * 规则：颜色只用这些名字，不再在模板里写任意 hex；圆角只用 4 / 6 / 10。
 */
export default defineConfig({
  presets: [
    // Tailwind 3 / Windi CSS compatible utilities without global reset preflights,
    // keeping Element Plus and Cesium widget styles intact.
    presetWind3(),
  ],
  theme: {
    colors: {
      atlas: {
        shell: '#0a1122',
        raised: '#0f1930',
        inset: '#060c18',
        line: 'rgba(138, 181, 232, 0.16)',
        'line-strong': 'rgba(150, 192, 240, 0.34)',
        ink: '#e8f0fb',
        ink2: '#a9bed8',
        ink3: '#7489a6',
        accent: '#5fa9f0',
        ok: '#46c98e',
        warn: '#e0a23d',
        danger: '#dc5a4f',
        violet: '#a48bf0',
      },
      // 兼容旧命名，指向同一组值，逐步替换
      twin: {
        accent: '#5fa9f0',
        violet: '#a48bf0',
        ink: '#e8f0fb',
        text: '#a9bed8',
        muted: '#7489a6',
        sub: '#a9bed8',
        warn: '#e0a23d',
        danger: '#dc5a4f',
      },
    },
  },
  rules: [
    ['tabular', { 'font-variant-numeric': 'tabular-nums' }],
    ['bg-twin-glass', { background: 'var(--atlas-shell)' }],
    ['bg-twin-header', { background: 'var(--atlas-raised)' }],
    ['bg-twin-dock', { background: 'var(--atlas-shell)' }],
    ['shadow-twin', { 'box-shadow': 'var(--atlas-shadow)' }],
    ['backdrop-twin', {}],
    ['backdrop-twin-bar', {}],
  ],
  shortcuts: {
    'twin-dock':
      'flex flex-col min-h-0 rounded-[10px] bg-twin-glass border border-solid border-[var(--atlas-line)] shadow-twin overflow-hidden pointer-events-auto',
    'twin-card':
      'rounded-[6px] bg-[var(--atlas-raised)] border border-solid border-[var(--atlas-line)]',
    'twin-section-title': 'm-0 text-[12px] font-600 text-[var(--atlas-ink-2)]',
    'twin-divider-b': 'border-0 border-b border-solid border-[var(--atlas-line)]',
  },
})
