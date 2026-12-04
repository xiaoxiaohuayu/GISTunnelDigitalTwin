import type { Cartesian3, Matrix4 } from 'cesium'
import type { EngineHandle } from './engine'

/** 弯曲中线在指定里程处的局部几何采样信息 */
export interface TunnelCurveSample {
  /** 沿中线水平里程（米） */
  station: number
  /** 局部切线方位角（度，正北为 0° 顺时针） */
  headingDeg: number
  /** 局部纵坡（%，正值上坡，负值下坡） */
  gradePercent: number
  /** 局部水平曲率（1/m，左弯为正，右弯为负） */
  curvature: number
  /** 局部超高旋转角（弧度） */
  superelevationRad: number
}

/** 世界三维坐标投影到隧道弯曲中线的结果 */
export interface TunnelWorldProjection {
  /** 最近洞筒下标 */
  tube: number
  /** 沿中线水平里程（米） */
  station: number
  /** 相对所属洞筒中心线的横向偏移（米，+Y 左正右负） */
  lateral: number
  /** 相对路面基准面的高度偏移（米） */
  height: number
  /** 到该洞筒中心线的三维距离平方（m²） */
  distanceSq: number
  /** 投影点处的局部方位角（度） */
  headingDeg: number
  /** 投影点处的局部纵坡（%） */
  gradePercent: number
}

export interface TunnelSurvey {
  project?: import("../engines/projectConfig").TunnelProject
  heading?:number
  tubeIndices?:number[]
  actualPointAt?: (tube:number,distance:number,lateral:number,height:number)=>Cartesian3
  profileY?: (tube:number,lateral:number)=>number
  tubes: Cartesian3[][]
  length: number
  minCover: number
  grade: number
  center: Cartesian3
  pointAt?: (tube:number,distance:number,lateral:number,height:number) => Cartesian3
  boreNames?: string[]
  /** 是否为弯曲中线隧道 */
  isCurved?: boolean
  /** 最小平面弯曲半径（米，直线为 Infinity） */
  minCurveRadius?: number
  /** 获取指定里程与世界点处的局部水平标架（+X 沿该处切线，+Y 沿左法向，+Z 竖直向上） */
  frameAt?: (station: number, point: Cartesian3) => Matrix4
  /** 获取指定里程处的局部切线方位角、纵坡与曲率 */
  sampleAt?: (station: number) => TunnelCurveSample
  /** 将世界三维点投影到弯曲中线，反算洞筒、里程与偏移（用于拖拽/相机/拾取） */
  projectWorldPoint?: (worldPoint: Cartesian3, tubeHint?: number) => TunnelWorldProjection | null
}

export interface RoamingState {playing:boolean;tube:0|1;speed:number;distance:number;length:number}

export interface TunnelMapHandle extends EngineHandle {
  editPortalPosition:(kind:string,end:number)=>void
  startPositionEdit:(id:string)=>void
  previewPosition:(patch:Partial<import("../engines/projectConfig").AssetRecord>)=>void
  savePositionEdit:()=>Promise<void>
  cancelPositionEdit:()=>void
  applyProject:(project:import("../engines/projectConfig").TunnelProject|null)=>Promise<void>
  previewAsset:(asset:import("../engines/projectConfig").AssetRecord)=>void
  commitAssetRecord:(asset:import("../engines/projectConfig").AssetRecord,nextProject?:import("../engines/projectConfig").TunnelProject)=>Promise<void>
  attachEditorGizmo:(id:string,options:{mode:import('../editor/editorStore').GizmoMode;snapMode:import('../editor/editorStore').SnapMode;onPreview?:(record:import('../engines/projectConfig').AssetRecord)=>void;onCommit:(before:import('../engines/projectConfig').AssetRecord,after:import('../engines/projectConfig').AssetRecord)=>void;onCancel?:()=>void})=>void
  setEditorGizmoOptions:(options:{mode?:import('../editor/editorStore').GizmoMode;snapMode?:import('../editor/editorStore').SnapMode})=>void
  detachEditorGizmo:()=>void
  captureCameraBookmark:(name:string)=>import('../engines/projectConfig').CameraBookmark
  flyToCameraBookmark:(bookmark:import('../engines/projectConfig').CameraBookmark)=>void
  setSceneVisuals:(visuals:Partial<import('../engines/projectConfig').SceneVisualSettings>)=>void
  pickTunnelDropLocation:(clientX:number,clientY:number)=>import('../engines/dropPlacement').TunnelDropLocation|null
  updateTrafficSigns: (config: import('./scene').TrafficSignsConfig) => Promise<void>
  updatePortalSign: (config: import('./scene').PortalSignConfig) => Promise<void>
  setDetectionVisible: (visible:boolean) => void
  focusCamera: (id:string) => void
  setRoamingOptions: (patch:Partial<Pick<RoamingState,'tube'|'speed'>>) => void
  seekRoaming: (progress:number) => void
  clearDeviceSelection: () => void
  setCanopyVisible: (visible: boolean) => void
  setTrafficVisible: (visible: boolean) => void
  setSystems: (patch: Partial<import('../engines/tunnelSystemsState').SystemsState>) => import('../engines/tunnelSystemsState').SystemsState
  focusIncident: () => void
  focusDevice: (id: string) => void
  playIntro: () => void
  skipIntro: () => void
  setRoaming: (enabled: boolean) => void
  setCameraGuardEnabled: (enabled: boolean) => void
  setWallsVisible: (visible: boolean) => void
  setUnderground: (enabled: boolean) => void
  focusLayBy: () => void
  focusSubstation: () => void
  focusPortal: (end?: 0 | 1) => void
  focusInterior: (crossPassage?: boolean) => void
}
