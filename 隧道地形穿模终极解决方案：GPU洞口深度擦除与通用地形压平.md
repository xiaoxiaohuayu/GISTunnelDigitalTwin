# 隧道地形穿模终极解决方案：GPU 洞口深度擦除与通用地形压平

## 一、背景与根因分析

在 Cesium 真实地形（Cesium World Terrain）场景下，隧道群容易同时出现四类视觉与几何问题：

1. **隧道纵断面起伏（过山车效应）**：中间控制点高程随地表起伏，导致洞内路面上下颠簸，不符合公路隧道恒坡与平滑竖曲线规范。
2. **露天引道与斜山坡穿模**：洞口外露天引道、跨谷高架桥头与斜交山坡相交时，固定长度的矩形裁剪框要么切得太短导致山嘴插穿桥面，要么切得太长把低于路面的绿坡挖成无底黑洞。
3. **洞内出现绿色地形穿洞（最隐蔽的渲染根因）**：
   - 仅仅依赖 2D 平面 `ClippingPolygon` 向洞内挖洞，本质上是在和 Cesium 动态地形 LOD 对抗；
   - 远近视角切换时，粗糙瓦片中跨度达 `50m ~ 100m` 的大三角形棱边会从裁剪框外直接斜切进洞内，导致从洞口外平视望进洞内时出现一块深绿斜角山皮堵路；
   - 同时，为了遮住大面积裁剪边缘而硬补的长侧坡容易在洞门旁拉出拧巴的竖向纸片。
4. **实景山体下隧道全埋地下或洞身破土露头**：高程基准脱离真实山峰—山谷地形剖面，设高则洞身破土穿模，设低则整组隧道埋在地下不可见。

---

## 二、总体解决方案架构

本方案放弃“向洞内深挖 2D 裁剪框”的脆弱思路，采用 **四层协同、全隧道通用** 的工程架构，对任意数量、任意弯曲弧度、任意斜交山坡的隧道群自动生效：

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 1. 线形与埋深层（平纵分离 + 纵坡顺平 + 埋深体检）                           │
│    centerlineMath.ts / tunnelGroupMath.ts / studioTerrainProfile.ts     │
├─────────────────────────────────────────────────────────────────────────┤
│ 2. 室外露天道路层（通用地形实时压平包装器 FlattenedTerrainProvider）        │
│    terrainFlattenMath.ts / studioTerrainFlattener.ts                    │
│    -> 只降不升（cut-only）压平突出的斜山嘴，保留深谷与 100% 原生卫星绿坡   │
├─────────────────────────────────────────────────────────────────────────┤
│ 3. 洞内视野层（GPU 硬件级洞口 Stencil 深度擦除传送门，全场仅 2 个 DrawCall） │
│    studioPortalWindow.ts                                                │
│    -> 仅擦除可见黄黑拱圈门洞内的地形深度，0 像素洞内地形、绝不透视穿帮      │
├─────────────────────────────────────────────────────────────────────────┤
│ 4. 洞口近景与进洞层（紧凑自适应开挖 + 清水混凝土挡墙 + 进洞隐藏地表）       │
│    studioPortalExcavation.ts / cameraGuard.ts / StudioCesiumEngine.ts   │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 三、核心技术实现详解

### 3.1 GPU 硬件级洞口 Stencil 深度擦除传送门（核心突破）

**核心文件**：`src/studio/engine/studioPortalWindow.ts`

在 WebGL 渲染管线中，屏幕像素谁遮挡谁完全由深度缓冲（Depth Buffer）决定。Cesium 1.146 默认 `SceneFramebuffer` 已开启 `depthStencil: true`，且渲染顺序严格为：

`Pass.GLOBE（画真实地球山体） -> Pass.OPAQUE（画普通 Primitive 与模型） -> Pass.TRANSLUCENT`

我们创建一个全局唯一的 `PrimitiveCollection`，通过 `viewer.scene.primitives.lowerToBottom(collection)` 始终沉底在 `Pass.OPAQUE` 最前面，全场所有可见洞口合并为仅 **2 个 DrawCall**：

#### Pass A：Stencil 标记（只标记可见的门洞拱圈区域）
- 在每座隧道每个暴露洞口的端墙平面（`x = -1.42m`）生成略内缩 `14cm` 的半圆形拱门蒙版网格，精准贴合黄黑反光拱圈内缘。
- RenderState 配置：
  - `colorMask: { red: false, green: false, blue: false, alpha: false }`（完全不可见）
  - `depthTest: { enabled: true, func: GL_LEQUAL }`（若门洞被前景山峰或桥墩挡住则不通过，绝不透视穿帮）
  - `depthMask: false`
  - `stencilTest: ALWAYS -> zPass: REPLACE(1)`
- **结果**：仅屏幕上当前能直接透过拱圈看到的洞口区域被写入 `Stencil = 1`，其余 99.9% 的山体、天空、山背面均为 `0`。

#### Pass B：门洞深度擦除（兼容 Cesium 对数深度缓冲 `LOG_DEPTH`）
- 使用同一批拱门几何体，但绑定自定义齐次远平面 Vertex Shader：

```glsl
vec4 clip = czm_modelViewProjectionRelativeToEye * p;
if (clip.w > 0.0) {
    float targetW = czm_currentFrustum.x + (czm_currentFrustum.y - czm_currentFrustum.x) * 0.999;
    float scale = targetW / clip.w;
    gl_Position = vec4(clip.x * scale, clip.y * scale, targetW * 0.9999, targetW);
} else {
    gl_Position = clip;
}
```

- **数学原理**：
  - 乘以齐次系数 `scale = targetW / clip.w` 后，屏幕坐标 `(x/w, y/w)` 严格不变；
  - `gl_Position.w` 被推至当前视锥 `99.9%` 远平面，使 Cesium 自动注入的 `czm_vertexLogDepth() / czm_writeLogDepth()` 与标准深度缓冲都安全写入接近 `1.0` 的最远深度且不会被 `discard`。
- RenderState 配置：
  - `colorMask`: 全 `false`
  - `depthTest: { enabled: true, func: GL_ALWAYS }`
  - `depthMask: true`
  - `depthRange: { near: 0.9999, far: 1.0 }`
  - `stencilTest: EQUAL(1) -> zPass: ZERO`（擦完深度顺手把 Stencil 归 `0`，每帧零残留）
- **效果**：紧接着执行的隧道内壁、路面、车流、设备全部按正常 3D 深度绘制；洞外山体 100% 实体遮挡藏在山后的隧道，透过门洞望进隧道 `0 ~ 500m` 范围内 100% 绝无任何地形穿洞。

---

### 3.2 通用地形实时压平包装函数（解决洞外斜山嘴穿桥面/引道）

**核心文件**：`src/studio/geometry/terrainFlattenMath.ts`、`src/studio/engine/studioTerrainFlattener.ts`

为了避免洞外露天引道、跨谷桥头被斜交山坡穿模，同时保留原生卫星山体和山谷深渊，封装了两个公共函数：

1. **`extractTunnelGroupFlattenCorridors(doc)`**：
   - 自动扫描整组隧道群，提取所有洞外自由引道与非 0m 露天连接段（跨谷桥/明线公路），跳过 0m 紧邻分界棚洞；
   - 在紧邻洞门两端自动设置保护淡入区（`startFadeMeters / endFadeMeters`），防止压塌洞门正上方的原生山峰。
2. **`createFlattenedTerrainProvider(baseProvider, corridors)`**：
   - 包装原始 `TerrainProvider`，拦截 `requestTileGeometry`；
   - 先用经纬度弧度包围盒做 O(1) 快速剔除，99.9% 不相交的瓦片零开销原样放行；
   - 对相交的 `QuantizedMeshTerrainData` 瓦片，按纯经纬度函数 `evaluateCorridorsFlattenedHeight(lonRad, latRad, rawHeight, corridors)` 计算压平高程并无损重编码：
     - **只降不升（cut-only）**：`rawHeight <= roadZ - clearance` 的深谷地貌原样保留；
     - **平滑放坡**：路基净宽内压平至路面下方 `1.8~2.0m`，外侧 `24~26m` 内按 `smoothstep` 平滑过渡回原山体；
     - **零瓦片裂缝**：压平完全只依赖地理经纬度，相邻瓦片共享边界顶点计算结果严格一致。
3. **增量热更新**：在 `StudioCesiumEngine.ts` 中通过 `buildCorridorsSignature(corridors)` 比对几何签名，只有路线、引道或连接段坐标变化时才更新 `viewer.terrainProvider`，编辑设施与设备零重载。

---

### 3.3 洞口精细化贴山与进洞防穿山

**核心文件**：`src/studio/engine/studioPortalExcavation.ts`、`src/engines/cameraGuard.ts`、`src/studio/engine/StudioCesiumEngine.ts`

1. **逐行自适应斜多边形门前裁剪**：
   - 因为洞内视野已由 GPU Portal Stencil 深度擦除 100% 保障，洞口后端裁剪收敛至紧凑的 `10.5m`；
   - 门前按左/中/右每一行独立扫描真实出山斜线 `rowFrontX[iy]`，生成贴合山坡等高线的斜多边形，避免左幅多挖黑洞或右幅少切穿模；
   - 洞外下坡悬空段自动补建预应力箱梁腹板、盖梁与双柱落地桥墩。
2. **工程级洞口构件材质**：
   - 仰坡与路堑边坡采用程序化「菱形混凝土格构梁 + 深林植草护坡」材质，色温对齐周围卫星山体；
   - 两侧翼墙与双洞中隔墙为带厚度的三维实体清水混凝土挡墙（含钢模板拼缝、泄水孔、压顶帽梁与底部防撞台基）；
   - 洞口广场采用带 `4.5m` 切缝的拉毛水泥混凝土铺装；
   - 洞门题字平面微调外移至 `x = -1.68m`，彻底消除斜视深度冲突闪烁。
3. **进出洞地表切换与相机防穿山**：
   - 室外保持 `globe.show = true`、`translucency.enabled = false`、`depthTestAgainstTerrain = true`，山体 100% 不透明实体显示；
   - 相机跨过洞门进入洞身内部时自动切换 `globe.show = false` 并由 `cameraGuard` 防穿墙，退出洞口后瞬间恢复实体山体。

---

### 3.4 线形顺平、真实选址与预览漫游

- **平纵分离与单调纵坡**：在 `src/studio/geometry/centerlineMath.ts` 与 `src/studio/geometry/tunnelGroupMath.ts` 中实现默认 `verticalProfileMode = 'linear'`（平面向心 Catmull-Rom + 竖向线性恒坡）与连接段 Fritsch-Carlson 单调 Hermite 竖向约束，根治隧道纵断面起伏。
- **真实双峰深谷演示选址**：在 `src/studio/schema/defaultScene.ts` 中基于都江堰紫坪铺实测山峰—山谷高程剖面设置默认 3 座隧道群（青山 1 号 `1000m` + `475m` 跨谷高架桥 + 青山 2 号 `755m` + 0m 棚洞分界 + 青山 3 号 `660m`），洞身全线零露头、洞口与跨谷桥实景清晰可见，并在 `src/studio/store/useTunnelStudioStore.ts` 中支持旧缓存自动迁移。
- **预览页全群自动漫游**：新建 `src/studio/engine/studioRoamingController.ts` 与 `src/studio/components/StudioRoamingBar.vue`，支持当前隧道 / 全群贯通连续穿行、变速、进度拖拽、上下行切换、反向、视角高度切换及快捷键控制。

---

## 四、核心改动文件索引

- `src/studio/engine/studioPortalWindow.ts`：GPU 洞口 Stencil 深度擦除传送门（全场 2 DrawCall）
- `src/studio/geometry/terrainFlattenMath.ts`：通用露天道路压平走廊提取与纯数学压平求值
- `src/studio/engine/studioTerrainFlattener.ts`：`createFlattenedTerrainProvider` 通用地形实时压平包装器
- `src/studio/engine/studioPortalExcavation.ts`：紧凑逐行斜多边形洞口开挖、格构护坡、清水混凝土挡墙与引桥桥墩
- `src/studio/engine/studioPortalSite.ts`：洞口题字深度偏移修复与开挖接入
- `src/studio/engine/StudioCesiumEngine.ts`：接入地形压平包装器、Portal Window 底层排序与进出洞地表切换
- `src/studio/engine/studioTunnelGroupRenderer.ts`：上下文隧道洞口开挖与裁剪汇总
- `src/studio/schema/defaultScene.ts`、`src/studio/store/useTunnelStudioStore.ts`：双峰深谷默认选址与旧缓存自动迁移
- `tests/studioTerrainFlattener.test.ts`、`tests/studioAlignment.test.ts`：压平数学库与线形平纵分离单元测试（13/13 通过）
