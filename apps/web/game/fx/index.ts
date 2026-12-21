// 3D effects live in "./three" so menus can use the bus without loading three.js.
export {
  computeEdgeArrow,
  resolveArrowInsets,
  type ArrowEdge,
  type EdgeArrowPlacement,
  type EdgeInsets,
  type ProjectedPoint,
  type ViewportSize,
  type WorldProjector,
} from "./arrowMath";
export {
  FxBus,
  createFxBus,
  type FxEventListener,
  type GameFxEvent,
  type GameFxEventType,
  type WorldPointPx,
} from "./events";
export { FxOverlay, isValidExplorerUrl, type FxOverlayProps } from "./FxOverlay";
export {
  DEFAULT_HIT_STOP_MS,
  HitStopController,
  type HitStopStepResult,
} from "./hitStop";
