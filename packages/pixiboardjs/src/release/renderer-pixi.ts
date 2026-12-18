import type { BoardChangeSet, BoardDocument, BoardDocumentUpdate, ConnectionCurve, ConnectionEdgeVisual, ConnectionStyle, ConnectionVisualState, Point, WorldBounds } from "@pixi-board/core";
import type { CaptureRequest, RendererCaptureResult } from "../../../renderer-pixi/src/types";
export type { ConnectionCurve, ConnectionEdgeVisual, ConnectionStyle, ConnectionVisualState } from "@pixi-board/core";
export { createPixiApplicationFactory, loadPixiRuntime } from "../../../renderer-pixi/src/pixi-adapter";

/** Reveal / retract durations in milliseconds; 0 or omitted disables that direction. */
export type ConnectionAnimation = { reveal?: number; retract?: number };

/** Public, host-agnostic renderer configuration. Internal renderer ports remain bundled implementation details. */
export type PixiBoardRendererOptions = Readonly<Record<string, unknown>>;

/** Public drawing/query surface; the Pixi container remains an implementation detail. */
export declare class ConnectionRenderLayer {
  setEnabled(enabled: boolean): void;
  setSelected(id?: string): void;
  setStyle(style: Partial<ConnectionStyle>): void;
  setVisibleBounds(bounds?: WorldBounds): void;
  upsert(curve: ConnectionCurve, options?: { animate?: boolean }): void;
  remove(id: string, options?: { animate?: boolean }): void;
  hitTest(point: Point, tolerance: number): string | undefined;
  setAnimation(animation?: ConnectionAnimation): void;
  setReducedMotion(reduced: () => boolean): void;
  setEdgeVisual(id: string, visual?: ConnectionEdgeVisual): void;
  setEdgeVisuals(visuals: ReadonlyMap<string, ConnectionEdgeVisual> | Record<string, ConnectionEdgeVisual | undefined>): void;
  clearEdgeVisuals(): void;
  destroy(): void;
}

/** Declaration-only shape used while bundling the public pixiboardjs API. */
export declare class PixiBoardRenderer {
  constructor(options: PixiBoardRendererOptions);
  init(): Promise<void>;
  rebuild(snapshot: Readonly<BoardDocument>): Promise<void>;
  apply(update: BoardDocumentUpdate, changeSet: BoardChangeSet): Promise<"applied" | "rebuild-required">;
  createConnectionLayer(): Promise<ConnectionRenderLayer>;
  invalidateNode(nodeId: string): void;
  capture(input: CaptureRequest, options?: { signal?: AbortSignal; requestId?: string }): Promise<RendererCaptureResult>;
  destroy(): Promise<void>;
}

export { GridSpatialIndex } from "../../../renderer-pixi/src/spatial";
export declare const defaultConnectionStyle: ConnectionStyle;
export declare function normalizeConnectionStyle(style: ConnectionStyle): ConnectionStyle;
