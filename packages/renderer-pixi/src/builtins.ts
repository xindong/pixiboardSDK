import {
  fitMediaRect,
  layoutTextNode,
  readIntrinsicSize,
  resolveTextNoteColors,
  resolveTextureAssetRef,
  rotatedRectBounds,
  type AssetRef,
  type BoardNode,
  type ContentFit,
  type JsonValue,
  type TextLayoutResult,
  type TextThemeResolver,
} from "@pixi-board/core";
import type { NodeRendererRegistry } from "./registry";
import type { PixiDisplayObject, PixiGraphicsObject, PixiNodeRenderer, PixiNodeRendererContext, PixiNodeView, TextureLease } from "./types";

export type BuiltinRendererOptions = {
  getTextTheme?: () => TextThemeResolver | undefined;
  isEditingTextNode?: (nodeId: string) => boolean;
};

type TextViewState = {
  bg?: PixiGraphicsObject;
  text?: PixiDisplayObject;
  skeleton?: PixiGraphicsObject;
  lastResolution?: number;
};

const MAX_TEXT_TEXTURE_SIDE = 2048;
const SKELETON_SCREEN_FONT_THRESHOLD = 5;

type TextureState = {
  surface?: PixiDisplayObject;
  content: PixiDisplayObject;
  image: PixiDisplayObject;
  clip?: PixiDisplayObject;
  lease?: TextureLease;
  ref?: AssetRef;
  naturalWidth?: number;
  naturalHeight?: number;
  retryAttempt?: number;
  retryAt?: number;
  retry?: Promise<void>;
};

const TEXTURE_RETRY_BASE_MS = 1_000;
const TEXTURE_RETRY_MAX_MS = 30_000;

const base = <State>(create: PixiNodeRenderer<any, State>["create"], update: PixiNodeRenderer<any, State>["update"]): PixiNodeRenderer<any, State> => ({ create, update, destroy(view) { view.displayObject.destroy?.({ children: true }); } });
export function registerBuiltinRenderers(registry: NodeRendererRegistry, options: BuiltinRendererOptions = {}): void {
  if (!registry.has("rect")) registry.register("rect", base((node, ctx) => ({ displayObject: ctx.display.createRect?.(node.width, node.height, (node.props as any)?.fill ?? 0x7c8cf8) ?? ctx.display.createContainer(), state: {} }), (view, node) => applyTransform(view, node)));
  // Texture roles live in core so importers and renderers cannot drift back
  // toward decoding original video, audio, model, or document bytes.
  for (const type of ["image", "video", "audio", "model", "html", "markdown", "text-file", "file"] as const) registerTextureNode(registry, type);
  if (!registry.has("text")) registry.register("text", {
    create(node, ctx) {
      const displayObject = ctx.display.createContainer();
      const bg = ctx.display.createGraphics?.();
      if (bg) displayObject.addChild?.(bg);
      const text = ctx.display.createText?.("", {});
      if (text) displayObject.addChild?.(text);
      const skeleton = ctx.display.createGraphics?.();
      if (skeleton) {
        skeleton.visible = false;
        displayObject.addChild?.(skeleton);
      }
      const view: PixiNodeView<TextViewState> = { displayObject, state: { bg, text, skeleton } };
      syncTextView(view, node, ctx, options);
      return view;
    },
    update(view, node, ctx) {
      syncTextView(view, node, ctx, options);
    },
    destroy(view) { view.displayObject.destroy?.({ children: true }); },
  });
  if (!registry.has("unknown-node")) registry.register("unknown-node", base((node, ctx) => ({ displayObject: ctx.display.createText?.(`${node.type}\n${node.id}`, { fill: 0x9ca3af }) ?? ctx.display.createContainer(), state: {} }), (view, node) => applyTransform(view, node)));
}
function registerTextureNode(registry: NodeRendererRegistry, type: string): void {
  if (registry.has(type)) return;
  registry.register(type, {
    async create(node, ctx) {
      const ref = resolveTextureAssetRef(node, type);
      // No suitable role means there is nothing image-decodable to acquire. A
      // decoder failure is also non-fatal: keep a stable empty media view so a
      // later preview-ready asset change can recover without breaking rebuild.
      let retryAt: number | undefined;
      const lease = ref
        ? await ctx.assets.acquireTexture(ref, { kind: type }).catch((error) => {
          if (ctx.signal.aborted) throw error;
          // Allow the next same-ref update to retry immediately; only repeated
          // failures enter the backoff window.
          retryAt = 0;
          return undefined;
        })
        : undefined;
      if (ctx.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const displayObject = ctx.display.createContainer();
      // A fixed backing surface gives every built-in a stable node-sized target
      // for hit testing, capture and future child masking without changing the
      // content's independent aspect ratio.
      const surface = ctx.display.createRect?.(node.width, node.height, 0x000000);
      if (surface) {
        surface.alpha = 0;
        displayObject.addChild?.(surface);
      }
      const content = ctx.display.createContainer();
      const image = await ctx.display.createImage?.(ref, node) ?? ctx.display.createContainer();
      if (lease?.texture !== undefined) image.texture = lease.texture;
      // Keep the lease visible on the root view for callers that inspect the
      // active texture. The root is also the stable placement/culling object.
      if (lease?.texture !== undefined) displayObject.texture = lease.texture;
      content.addChild?.(image);
      displayObject.addChild?.(content);
      displayObject.mediaKind = type;
      const dimensions = textureDimensions(image, lease);
      const clip = ctx.display.createRect?.(1, 1, 0xffffff);
      if (clip) {
        // Pixi skips invisible objects while building a stencil mask. The clip
        // is hidden again for non-cover fits by applyMediaGeometry.
        clip.visible = true;
        content.addChild?.(clip);
      }
      const state: TextureState = {
        surface,
        content,
        image,
        clip,
        lease,
        ref,
        naturalWidth: dimensions.width,
        naturalHeight: dimensions.height,
        retryAt,
      };
      applyMediaGeometry(displayObject, state, node);
      return { displayObject, state };
    },
    async update(view, node, ctx) {
      const state = view.state as TextureState;
      applyMediaGeometry(view.displayObject, state, node);

      // A failed initial acquisition leaves the same view active. The renderer
      // sends same-ref changes through update(), so retry here; without a
      // cooldown every document update could start another decode.
      if (!state.ref || state.lease || state.retryAt === undefined || Date.now() < state.retryAt || ctx.signal.aborted) return;
      if (state.retry) await state.retry;
      if (ctx.signal.aborted || state.lease || state.retryAt === undefined || Date.now() < state.retryAt) return;
      const retry = (async () => {
        try {
          const lease = await ctx.assets.acquireTexture(state.ref!, { kind: type });
          if (ctx.signal.aborted) {
            lease.release?.();
            return;
          }
          state.lease = lease;
          state.retryAt = undefined;
          state.retryAttempt = undefined;
          if (lease.texture !== undefined) {
            state.image.texture = lease.texture;
            view.displayObject.texture = lease.texture;
          }
          const dimensions = textureDimensions(state.image, lease);
          state.naturalWidth = dimensions.width;
          state.naturalHeight = dimensions.height;
          applyMediaGeometry(view.displayObject, state, node);
        } catch {
          if (!ctx.signal.aborted) scheduleTextureRetry(state);
        }
      })();
      state.retry = retry;
      try {
        await retry;
      } finally {
        state.retry = undefined;
      }
    },
    destroy(view) { view.displayObject.destroy?.({ children: true }); },
  });
}
function parseColorSpec(color: string | number): { color: number | string; alpha: number } {
  if (typeof color === "number") return { color, alpha: 1 };
  const trimmed = color.trim();
  const hex8 = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})$/.exec(trimmed);
  if (hex8) {
    return {
      color: Number.parseInt(hex8[1], 16),
      alpha: Number.parseInt(hex8[2], 16) / 255,
    };
  }
  if (trimmed === "transparent") return { color: 0x000000, alpha: 0 };
  return { color: trimmed, alpha: 1 };
}

function computeTextResolution(scale: number | undefined, width: number, height: number): number {
  const dpr = typeof globalThis.devicePixelRatio === "number" && Number.isFinite(globalThis.devicePixelRatio) && globalThis.devicePixelRatio > 0
    ? Math.min(2, globalThis.devicePixelRatio)
    : 1;
  const effective = dpr * (scale !== undefined && Number.isFinite(scale) && scale > 0 ? scale : 1);
  const bucket = effective <= 1.15 ? 1 : effective <= 2.15 ? 2 : effective <= 3.15 ? 3 : 4;
  const maxDim = Math.max(1, width, height);
  const safeCap = Math.max(1, Math.floor(MAX_TEXT_TEXTURE_SIDE / maxDim));
  return Math.min(bucket, safeCap);
}

function drawTextBackground(
  bg: PixiGraphicsObject | undefined,
  node: Readonly<BoardNode<JsonValue>>,
  layout: TextLayoutResult,
  backgroundColor: string | number,
  borderColor: string | number,
): void {
  if (!bg?.clear) return;
  const width = Math.max(1, node.width);
  const height = Math.max(1, node.height);
  bg.clear();

  if (layout.variant === "note") {
    const r = Math.min(layout.borderRadius, width / 2, height / 2);
    // Subtle native Graphics shadow gives sticky notes visual lift without a WebGL filter cost.
    if (bg.roundRect) {
      bg.roundRect(0, 3, width, height, r).fill?.({ color: 0x0f172a, alpha: 0.08 });
      const fill = parseColorSpec(backgroundColor);
      bg.roundRect(0, 0, width, height, r).fill?.(fill);
      const border = parseColorSpec(borderColor);
      if (border.alpha > 0) {
        bg.roundRect(0.5, 0.5, Math.max(1, width - 1), Math.max(1, height - 1), Math.max(0, r - 0.5))
          .stroke?.({ width: 1, color: border.color, alpha: border.alpha });
      }
    } else {
      const fill = parseColorSpec(backgroundColor);
      bg.rect?.(0, 0, width, height).fill?.(fill);
    }
    return;
  }

  // Plain text keeps an invisible full-box hit surface so gaps between glyphs remain clickable.
  bg.rect?.(0, 0, width, height).fill?.({ color: 0x000000, alpha: 0 });
}

function drawTextSkeleton(
  skeleton: PixiGraphicsObject | undefined,
  layout: TextLayoutResult,
  skeletonColor: string | number,
): void {
  if (!skeleton?.clear) return;
  skeleton.clear();
  const spec = parseColorSpec(skeletonColor);
  const lineCount = Math.min(4, Math.max(1, layout.lines.filter((line) => line.trim().length > 0).length || 1));
  const barHeight = Math.max(4, Math.min(12, Math.round(layout.fontSize * 0.42)));
  const gap = Math.max(6, Math.round(barHeight * 0.9));
  const blockHeight = lineCount * barHeight + (lineCount - 1) * gap;
  const startY = layout.padding + Math.max(0, Math.floor((layout.innerHeight - blockHeight) / 2));

  for (let i = 0; i < lineCount; i++) {
    const ratio = i === lineCount - 1 && lineCount > 1 ? 0.62 : i % 2 === 1 ? 0.84 : 0.94;
    const barWidth = Math.max(16, Math.round(layout.innerWidth * ratio));
    const x = layout.align === "center"
      ? layout.padding + Math.floor((layout.innerWidth - barWidth) / 2)
      : layout.align === "right"
        ? layout.padding + Math.max(0, layout.innerWidth - barWidth)
        : layout.padding;
    const y = startY + i * (barHeight + gap);
    if (skeleton.roundRect) skeleton.roundRect(x, y, barWidth, barHeight, barHeight / 2).fill?.(spec);
    else skeleton.rect?.(x, y, barWidth, barHeight).fill?.(spec);
  }
}

function syncTextView(
  view: PixiNodeView<TextViewState>,
  node: Readonly<BoardNode<JsonValue>>,
  ctx: PixiNodeRendererContext,
  options: BuiltinRendererOptions,
): void {
  applyPlacement(view, node);
  const props = (node.props && typeof node.props === "object" && !Array.isArray(node.props)
    ? node.props
    : {}) as Record<string, unknown>;
  const rawStyle = (props.style && typeof props.style === "object" && !Array.isArray(props.style)
    ? props.style
    : {}) as Record<string, unknown>;
  const layout = layoutTextNode(props, { width: node.width, height: node.height }, { fallbackName: node.name });
  const colors = resolveTextNoteColors(layout.variant, layout.tone, options.getTextTheme?.());
  const textFill = (typeof rawStyle.fill === "string" || typeof rawStyle.fill === "number") ? rawStyle.fill : colors.text;
  const backgroundColor = (typeof rawStyle.backgroundColor === "string" || typeof rawStyle.backgroundColor === "number")
    ? rawStyle.backgroundColor
    : colors.background;
  const borderColor = (typeof rawStyle.borderColor === "string" || typeof rawStyle.borderColor === "number")
    ? rawStyle.borderColor
    : colors.border;

  drawTextBackground(view.state.bg, node, layout, backgroundColor, borderColor);

  const isEditing = options.isEditingTextNode?.(node.id) ?? false;
  const scale = ctx.lod.scale;
  const useSkeleton = !isEditing
    && layout.variant === "note"
    && view.state.skeleton !== undefined
    && scale !== undefined
    && layout.fontSize * scale < SKELETON_SCREEN_FONT_THRESHOLD;

  const text = view.state.text;
  if (text) {
    // Text nodes use layout width as a wrapping box, never as a scale target.
    // Explicit '\n' lines from layoutTextNode keep CJK/Latin wrapping consistent
    // with the inline DOM editor and resize height calculations (ADR 0022).
    const style: Record<string, unknown> = {
      ...rawStyle,
      fontFamily: layout.fontFamily,
      fontSize: layout.fontSize,
      fontWeight: layout.fontWeight,
      fontStyle: layout.fontStyle,
      lineHeight: layout.lineHeightPx,
      fill: textFill,
      align: layout.align,
      wordWrap: rawStyle.wordWrap !== false,
      wordWrapWidth: layout.innerWidth,
    };
    if (layout.variant === "plain" && rawStyle.breakWords === undefined) style.breakWords = true;
    text.text = layout.wrappedText;
    text.style = style;

    const resolution = computeTextResolution(scale, layout.innerWidth, Math.max(layout.contentHeight, layout.lineHeightPx));
    if (view.state.lastResolution !== resolution) {
      text.resolution = resolution;
      view.state.lastResolution = resolution;
    }

    // Pixi.Text bounds match its longest line rather than wordWrapWidth, so
    // centre/right alignment must also offset x within the inner text box.
    const measuredWidth = typeof text.width === "number" && Number.isFinite(text.width) && text.width > 0
      ? Math.min(layout.innerWidth, text.width)
      : Math.min(layout.innerWidth, layout.maxLineWidth);
    text.x = layout.align === "center"
      ? layout.padding + Math.max(0, Math.floor((layout.innerWidth - measuredWidth) / 2))
      : layout.align === "right"
        ? layout.padding + Math.max(0, Math.floor(layout.innerWidth - measuredWidth))
        : layout.padding;
    text.y = layout.textY;
    text.visible = !isEditing && !useSkeleton;
  }

  if (view.state.skeleton) {
    if (useSkeleton) {
      drawTextSkeleton(view.state.skeleton, layout, colors.skeleton);
      view.state.skeleton.visible = true;
    } else {
      view.state.skeleton.visible = false;
    }
  }
}
function applyPlacement(view: PixiNodeView, node: Readonly<BoardNode<JsonValue>>): void { const d = view.displayObject; d.x = node.x; d.y = node.y; d.rotation = node.rotation; d.zIndex = node.zIndex; }
function applyTransform(view: PixiNodeView, node: Readonly<BoardNode<JsonValue>>): void { applyPlacement(view, node); const d = view.displayObject; d.width = node.width; d.height = node.height; }

function applyMediaGeometry(displayObject: PixiDisplayObject, state: TextureState, node: Readonly<BoardNode<JsonValue>>): void {
  displayObject.x = node.x;
  displayObject.y = node.y;
  displayObject.rotation = node.rotation;
  displayObject.zIndex = node.zIndex;

  const boxWidth = positiveDimension(node.width);
  const boxHeight = positiveDimension(node.height);
  const fit = mediaFit(node);
  const intrinsic = readIntrinsicSize(node.props) ?? (state.naturalWidth && state.naturalHeight
    ? { width: state.naturalWidth, height: state.naturalHeight }
    : undefined);
  const naturalWidth = positiveDimension(intrinsic?.width);
  const naturalHeight = positiveDimension(intrinsic?.height);
  const layout = mediaLayout(fit, boxWidth, boxHeight, naturalWidth, naturalHeight);
  const surface = state.surface;
  if (surface) {
    surface.x = 0;
    surface.y = 0;
    surface.width = boxWidth;
    surface.height = boxHeight;
  }
  state.image.visible = Boolean(state.ref) && boxWidth > 0 && boxHeight > 0;
  state.image.x = layout.x;
  state.image.y = layout.y;
  state.image.width = layout.width;
  state.image.height = layout.height;

  if (layout.clip) {
    if (state.clip) {
      // A cover image must not paint outside the node rectangle. The mask is a
      // child of the content container and moves/rotates with the outer view.
      // Non-cover fits hide it entirely.
      state.clip.width = boxWidth;
      state.clip.height = boxHeight;
      state.clip.visible = true;
      state.content.mask = state.clip;
    }
  } else if (state.clip) {
    state.clip.visible = false;
    state.content.mask = undefined;
  }
}

function mediaFit(node: Readonly<BoardNode<JsonValue>>): ContentFit {
  const props = node.props as Record<string, JsonValue>;
  const value = node.fit ?? props.fit ?? props.mediaFit;
  return value === "cover" || value === "stretch" || value === "contain" ? value : "contain";
}

function mediaLayout(
  fit: ContentFit,
  boxWidth: number,
  boxHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): { x: number; y: number; width: number; height: number; clip: boolean } {
  if (boxWidth <= 0 || boxHeight <= 0) return { x: 0, y: 0, width: 0, height: 0, clip: false };
  const rect = fitMediaRect(
    { width: boxWidth, height: boxHeight },
    naturalWidth > 0 && naturalHeight > 0
      ? { width: naturalWidth, height: naturalHeight }
      : undefined,
    fit,
  );
  return { ...rect, clip: fit === "cover" && naturalWidth > 0 && naturalHeight > 0 };
}

function textureDimensions(image: PixiDisplayObject, lease?: TextureLease): { width?: number; height?: number } {
  const texture = image.texture as any;
  const source = texture?.source;
  const width = [lease?.width, texture?.width, source?.width, image.width].find(isPositiveNumber);
  const height = [lease?.height, texture?.height, source?.height, image.height].find(isPositiveNumber);
  return typeof width === "number" && typeof height === "number" ? { width, height } : {};
}

function scheduleTextureRetry(state: TextureState): void {
  const attempt = (state.retryAttempt ?? 0) + 1;
  state.retryAttempt = attempt;
  state.retryAt = Date.now() + Math.min(TEXTURE_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 5), TEXTURE_RETRY_MAX_MS);
}

function positiveDimension(value: unknown): number { return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0; }
function isPositiveNumber(value: unknown): value is number { return positiveDimension(value) > 0; }
export function defaultBounds(node: BoardNode): ReturnType<typeof rotatedRectBounds> { return rotatedRectBounds(node); }
