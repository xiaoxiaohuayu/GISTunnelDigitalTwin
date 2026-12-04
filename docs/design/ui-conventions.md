# 界面实现约定（Atlas）

> 目的：让后续改动不再退回"每个面板一套手写值"。本文件是约束，不是建议。
> 令牌来源：`src/theme-command.css`（CSS 变量）与 `uno.config.ts`（工具类颜色）。
> 视觉方向：航图 / 工程图框。场景承担重量，界面负责精度。

---

## 1. 颜色

只使用下列令牌，**不再新增任意 hex**。

| 用途 | CSS 变量 | Uno 类 |
| --- | --- | --- |
| 面板底 | `--atlas-shell` | `bg-atlas-shell` |
| 卡片 / hover 底 | `--atlas-raised` | `bg-atlas-raised` |
| 凹槽 / 输入底 | `--atlas-inset` | `bg-atlas-inset` |
| 发丝线 | `--atlas-line` | `border-atlas-line` |
| 强调线 / 面板边 | `--atlas-line-strong` | `border-atlas-line-strong` |
| 主文字 | `--atlas-ink` | `text-atlas-ink` |
| 次文字 | `--atlas-ink-2` | `text-atlas-ink-2` |
| 弱文字 / 单位 | `--atlas-ink-3` | `text-atlas-ink-3` |
| 唯一交互色 | `--atlas-accent` | `text-atlas-accent` / `bg-atlas-accent/14` |
| 正常 / 通行 | `--atlas-ok` | `text-atlas-ok` |
| 预警 | `--atlas-warn` | `text-atlas-warn` |
| 告警 / 危险 | `--atlas-danger` | `text-atlas-danger` |

**语义色只用于状态**：状态点、状态词、数值、3D 标记、告警条。
不得用于：整卡底色、整卡描边、普通按钮、装饰。

透明度写法：`bg-atlas-accent/14`、`border-atlas-danger/50`（UnoCSS 斜杠语法），不要再写 `bg-[#xxxxxx]/14`。

## 2. 形状

- 圆角只有三档：`4px`（标签、输入、小控件）、`6px`（按钮、卡片）、`10px`（面板、抽屉）。
- 状态圆点用 `999px`，仅此一处。
- 阴影只有一档：`--atlas-shadow`。**禁止外发光（带颜色的 box-shadow）**。

## 3. 字号

| 用途 | 字号 | 字重 |
| --- | --- | --- |
| 元信息、单位、图例 | 11 | 400 |
| 次要正文、标签 | 12 | 400 |
| 正文、按钮、列表 | 13 | 400–500 |
| 面板标题 | 15 | 600 |
| KPI 数值 | 20–22 | 600，`tabular-nums` |

- 中文不加 `letter-spacing`（仅拉丁/单位可 `0.02em`）。
- 字重只用 400 / 500 / 600。
- 所有数字加 `tabular`。

## 4. 动效

- 时长：`120ms` 状态（hover / press / 选中）、`180ms` 面板、`240ms` 抽屉。
- 曲线：`cubic-bezier(0.2, 0, 0, 1)`。
- 只允许动 `transform / opacity / background-color / border-color / color`。
- 禁止 `transition: all`；UnoCSS 里不要写裸 `transition`，写 `transition-colors`。
- 任何动效都要有非动画的等价表达（文字、图标或颜色），并受 `prefers-reduced-motion` 约束。

## 5. 可访问性

- 可点击的卡片必须是 `<button>`；若内部还需嵌套按钮，用 `role="button" tabindex="0"` + `@keydown.enter/space.prevent`。
- 焦点环统一：`outline: 2px solid var(--atlas-accent); outline-offset: 2px`。
- 图标按钮必须有 `aria-label`；切换类按钮用 `aria-pressed`。
- 状态不得只靠颜色：状态点 + 状态词 + 位置/桩号。
- 正文对比度 ≥ 4.5:1。当前最低一对为 `--atlas-ink-3` 于 `--atlas-raised` = 4.88:1，接近下限，不要再调暗。

## 6. 版面

- 顶栏：单条 44–56px，三段式（标识 / 数据带 / 动作）；数据带用 `border-left` 发丝线分列，**不用 `·` 拼接**。
- 右栏：内容不足一屏时随内容收缩（`max-h` 而不是 `bottom-`），列表不足一屏时给空态文案，不留空玻璃。
- 底部工具条：按「视角 / 图层 / 环境」分组，组间 `1px` 发丝线；选中态用 `accent/14` 底 + 强调色文字，不用整块实心蓝。
- 空态统一 `.twin-empty`：一句话说明 + 一句数据来源说明 + 可选一个动作。

## 7. 响应式

| 断点 | 规则 |
| --- | --- |
| ≥1440 | 全量数据带 |
| 1280–1440 | 隐藏次级数据（`.is-secondary`） |
| 900–1280 | 隐藏整条数据带 |
| <768 | 右栏改底部抽屉（`max-height: 56dvh`，默认收起）；工具条横向滚动、不换行；隐藏操作提示 |
| <560 | 顶栏隐藏隧道选择器与徽标，只保留名称 |

验收：320px 与 200% 缩放不得出现裁切、不可达控件或横向滚动条。

## 8. 验证命令

```bash
pnpm typecheck
pnpm build
/Users/hao/.dsh/skills/impeccable/scripts/impeccable detect --json src   # 期望输出 []
```

改动涉及视觉时，另存 1280×800 与 390×844 两张截图到 `docs/design/shots/`（该目录的 png 已在 .gitignore 中）。
