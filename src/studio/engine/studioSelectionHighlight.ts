// @env browser
/**
 * 实景预览模式专用 3D 选中高亮边框（基于 3D 包围盒投影的锐利四角支架 + 虚线外框）
 *
 * 设计要点：
 * - 零模型材质侵入、零深度遮挡闪烁（Z-fighting），在隧道内外任意视角均清晰可见；
 * - 随相机旋转/平移/缩放实时重投影（挂载到 viewer.scene.preRender）；
 * - 支持按设备状态切换高亮色调（正常青蓝 / 告警红 / 故障琥珀）。
 */
import { Cartesian2, Cartesian3, Matrix4, SceneTransforms } from 'cesium'
import type { Viewer } from 'cesium'

export type SelectionHighlightTone = 'normal' | 'alarm' | 'fault'

export interface SelectionHighlightOptions {
  tone?: SelectionHighlightTone
}

const BOX_EDGES: readonly [number, number][] = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]

/** 每个顶点对应的 3 个相邻顶点（用于绘制 3D 四角 L 型高亮支架） */
const CORNER_NEIGHBORS: readonly [number, number, number][] = [
  [1, 2, 4], // 0: (-,-,-)
  [0, 3, 5], // 1: (-,-,+)
  [0, 3, 6], // 2: (-,+,-)
  [1, 2, 7], // 3: (-,+,+)
  [0, 5, 6], // 4: (+,-,-)
  [1, 4, 7], // 5: (+,-,+)
  [2, 4, 7], // 6: (+,+,-)
  [3, 5, 6], // 7: (+,+,+)
]

const TONE_COLORS: Record<SelectionHighlightTone, { stroke: string; bracket: string; glow: string }> = {
  normal: {
    stroke: '#38e8ff',
    bracket: '#7ef3ff',
    glow: 'rgba(56, 232, 255, 0.72)',
  },
  alarm: {
    stroke: '#ff5c57',
    bracket: '#ffb3b0',
    glow: 'rgba(255, 92, 87, 0.78)',
  },
  fault: {
    stroke: '#ffb84d',
    bracket: '#ffe0a3',
    glow: 'rgba(255, 184, 77, 0.75)',
  },
}

export interface StudioSelectionHighlightHandle {
  update: (frame: Matrix4, boxSize: [number, number, number]) => void
  setTone: (tone: SelectionHighlightTone) => void
  dispose: () => void
}

export function createStudioSelectionHighlight(
  viewer: Viewer,
  initialFrame: Matrix4,
  initialBoxSize: [number, number, number],
  options: SelectionHighlightOptions = {},
): StudioSelectionHighlightHandle {
  let frame = Matrix4.clone(initialFrame, new Matrix4())
  let boxSize: [number, number, number] = [...initialBoxSize]
  let tone: SelectionHighlightTone = options.tone ?? 'normal'

  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'studio-selection-highlight')
  svg.setAttribute('aria-hidden', 'true')
  Object.assign(svg.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    overflow: 'visible',
    zIndex: '6',
  })
  viewer.container.append(svg)

  const boxGroup = document.createElementNS(ns, 'g')

  const edgeLines = BOX_EDGES.map(() => {
    const line = document.createElementNS(ns, 'line')
    line.setAttribute('stroke-width', '1.4')
    line.setAttribute('stroke-dasharray', '5 4')
    line.setAttribute('stroke-opacity', '0.68')
    boxGroup.append(line)
    return line
  })

  const bracketLines: SVGLineElement[] = []
  for (let i = 0; i < 8 * 3; i++) {
    const line = document.createElementNS(ns, 'line')
    line.setAttribute('stroke-width', '2.8')
    line.setAttribute('stroke-linecap', 'round')
    line.setAttribute('stroke-opacity', '0.98')
    boxGroup.append(line)
    bracketLines.push(line)
  }

  svg.append(boxGroup)

  function applyToneColors(): void {
    const palette = TONE_COLORS[tone]
    boxGroup.style.filter = `drop-shadow(0 0 6px ${palette.glow})`
    for (const line of edgeLines) {
      line.setAttribute('stroke', palette.stroke)
    }
    for (const line of bracketLines) {
      line.setAttribute('stroke', palette.bracket)
    }
  }

  function render(): void {
    if (viewer.isDestroyed()) return
    const padX = Math.max(0.16, boxSize[0] * 0.08)
    const padY = Math.max(0.16, boxSize[1] * 0.08)
    const padZ = Math.max(0.16, boxSize[2] * 0.08)
    const hx = boxSize[0] * 0.5 + padX
    const hy = boxSize[1] * 0.5 + padY
    const hz = boxSize[2] * 0.5 + padZ

    const corners: (Cartesian2 | undefined)[] = []
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const world = Matrix4.multiplyByPoint(
            frame,
            new Cartesian3(sx * hx, sy * hy, sz * hz),
            new Cartesian3(),
          )
          corners.push(SceneTransforms.worldToWindowCoordinates(viewer.scene, world))
        }
      }
    }

    const visible = corners.every(Boolean)
    boxGroup.style.display = visible ? '' : 'none'
    if (!visible) return

    BOX_EDGES.forEach(([a, b], idx) => {
      const p1 = corners[a]!
      const p2 = corners[b]!
      const line = edgeLines[idx]!
      line.setAttribute('x1', p1.x.toFixed(1))
      line.setAttribute('y1', p1.y.toFixed(1))
      line.setAttribute('x2', p2.x.toFixed(1))
      line.setAttribute('y2', p2.y.toFixed(1))
    })

    let bracketIdx = 0
    for (let c = 0; c < 8; c++) {
      const origin = corners[c]!
      const neighbors = CORNER_NEIGHBORS[c]!
      for (let k = 0; k < 3; k++) {
        const target = corners[neighbors[k]!]!
        const frac = 0.24
        const ex = origin.x + (target.x - origin.x) * frac
        const ey = origin.y + (target.y - origin.y) * frac
        const line = bracketLines[bracketIdx++]!
        line.setAttribute('x1', origin.x.toFixed(1))
        line.setAttribute('y1', origin.y.toFixed(1))
        line.setAttribute('x2', ex.toFixed(1))
        line.setAttribute('y2', ey.toFixed(1))
      }
    }
  }

  applyToneColors()
  render()
  const removePreRender = viewer.scene.preRender.addEventListener(render)
  viewer.scene.requestRender()

  return {
    update(nextFrame: Matrix4, nextBoxSize: [number, number, number]) {
      frame = Matrix4.clone(nextFrame, frame)
      boxSize = [...nextBoxSize]
      render()
      viewer.scene.requestRender()
    },
    setTone(nextTone: SelectionHighlightTone) {
      if (tone === nextTone) return
      tone = nextTone
      applyToneColors()
      viewer.scene.requestRender()
    },
    dispose() {
      removePreRender()
      svg.remove()
      if (!viewer.isDestroyed()) {
        viewer.scene.requestRender()
      }
    },
  }
}
