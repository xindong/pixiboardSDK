import { rotatedRectBounds } from "./geometry";
import { TEXT_DEFAULTS } from "./layout";
import type { BoardNode, BoardNodePatch, JsonValue, NodeTypeDefinition, ResizeHandle } from "./types";

export type TextNodeVariant = "note" | "plain";

export type TextNodeTone = "yellow" | "blue" | "green" | "pink" | "purple" | "neutral";

export type TextNodeAlign = "left" | "center" | "right";

export type TextNodeStyle = {
  fontSize?: number;
  /** Line height multiplier (e.g. 1.4). Resolved to integer pixels for renderer and editor parity. */
  lineHeight?: number;
  fontWeight?: "normal" | "bold" | number;
  fontStyle?: "normal" | "italic";
  fontFamily?: string;
  fill?: string | number;
  backgroundColor?: string | number;
  borderColor?: string | number;
  borderRadius?: number;
  padding?: number;
  wordWrap?: boolean;
  breakWords?: boolean;
  align?: TextNodeAlign;
};

export type TextNodeProps = {
  text: string;
  variant?: TextNodeVariant;
  tone?: TextNodeTone;
  align?: TextNodeAlign;
  autoFit?: boolean;
  style?: TextNodeStyle;
};

export type TextNoteThemeColors = {
  background: string;
  border: string;
  text: string;
  skeleton: string;
};

export type TextThemeResolver = (variant: TextNodeVariant, tone: TextNodeTone) => TextNoteThemeColors;

export type TextMeasureFn = (text: string, font: {
  fontSize: number;
  fontFamily: string;
  fontWeight: string | number;
  fontStyle: string;
}) => number;

export type TextWrapResult = {
  lines: string[];
  /** True when an unbroken word exceeded the line width and had to split mid-word. */
  hardBroken: boolean;
  maxLineWidth: number;
};

export type TextLayoutResult = {
  variant: TextNodeVariant;
  tone: TextNodeTone;
  align: TextNodeAlign;
  autoFit: boolean;
  fontSize: number;
  lineHeight: number;
  /** Integer pixel line height shared by Pixi rendering and the inline DOM editor. */
  lineHeightPx: number;
  fontFamily: string;
  fontWeight: string | number;
  fontStyle: string;
  padding: number;
  borderRadius: number;
  innerWidth: number;
  innerHeight: number;
  lines: string[];
  wrappedText: string;
  maxLineWidth: number;
  contentHeight: number;
  /** Minimum outer height needed to fit all lines without clipping. */
  requiredHeight: number;
  /** Top offset of the text block inside the node (vertically centred on short notes). */
  textY: number;
};

export type TextNodeDefinitionOptions = {
  defaultVariant?: TextNodeVariant;
  defaultTone?: TextNodeTone;
  defaultAutoFit?: boolean;
  measureText?: TextMeasureFn;
};

export const TEXT_NOTE_TONES: readonly TextNodeTone[] = Object.freeze([
  "yellow",
  "blue",
  "green",
  "pink",
  "purple",
  "neutral",
] as const);

/**
 * Shared visual and sizing defaults for built-in sticky-note and plain text nodes (ADR 0022).
 */
export const TEXT_NOTE_DEFAULTS = {
  width: 260,
  height: 220,
  minWidth: 120,
  minHeight: 80,
  plainMinWidth: 48,
  padding: 20,
  borderRadius: 16,
  lineHeight: 1.4,
  defaultFontSize: 20,
  plainFontSize: TEXT_DEFAULTS.fontSize,
  minFontSize: 12,
  maxFontSize: 160,
  autoFitSizes: [44, 36, 28, 22, 18] as readonly number[],
  fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
} as const;

export const TEXT_NOTE_PALETTES: Readonly<Record<TextNodeTone, Readonly<TextNoteThemeColors>>> = Object.freeze({
  yellow: Object.freeze({ background: "#FEF3C7", border: "#D9770640", text: "#1F2937", skeleton: "#B4530945" }),
  blue: Object.freeze({ background: "#DBEAFE", border: "#2563EB3D", text: "#1E293B", skeleton: "#1D4ED840" }),
  green: Object.freeze({ background: "#DCFCE7", border: "#16A34A3D", text: "#14532D", skeleton: "#15803D40" }),
  pink: Object.freeze({ background: "#FCE7F3", border: "#DB27773D", text: "#3B0764", skeleton: "#BE185D40" }),
  purple: Object.freeze({ background: "#EDE9FE", border: "#7C3AED3D", text: "#2E1065", skeleton: "#6D28D940" }),
  neutral: Object.freeze({ background: "#F8FAFC", border: "#64748B4D", text: "#0F172A", skeleton: "#47556945" }),
});

const CJK_OR_FULLWIDTH = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uffef]/;

let cachedMeasureContext: CanvasRenderingContext2D | null | undefined;

function getBrowserMeasureContext(): CanvasRenderingContext2D | null {
  if (cachedMeasureContext !== undefined) return cachedMeasureContext;
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    cachedMeasureContext = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    cachedMeasureContext = canvas.getContext("2d");
  } catch {
    cachedMeasureContext = null;
  }
  return cachedMeasureContext;
}

/**
 * Measures text width using Canvas2D in browser environments and falls back to
 * a deterministic CJK/ASCII heuristic in headless/Node environments.
 */
export const defaultMeasureText: TextMeasureFn = (text, font) => {
  if (!text) return 0;
  const ctx = getBrowserMeasureContext();
  if (ctx) {
    ctx.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize}px ${font.fontFamily}`;
    return ctx.measureText(text).width;
  }
  let width = 0;
  for (const ch of text) {
    if (ch === " ") width += font.fontSize * 0.34;
    else if (CJK_OR_FULLWIDTH.test(ch)) width += font.fontSize * 1.02;
    else width += font.fontSize * 0.58;
  }
  return width;
};

export function isTextNodeVariant(value: unknown): value is TextNodeVariant {
  return value === "note" || value === "plain";
}

export function isTextNodeTone(value: unknown): value is TextNodeTone {
  return typeof value === "string" && value in TEXT_NOTE_PALETTES;
}

export function isTextNodeAlign(value: unknown): value is TextNodeAlign {
  return value === "left" || value === "center" || value === "right";
}

/**
 * Resolves the rendering variant for a text node.
 *
 * Legacy nodes that only carry `{ text, style }` without `variant`, `tone` or
 * `autoFit` continue to render as `"plain"` for backwards compatibility. Nodes
 * created via `createTextNodeDefinition()` receive `variant: "note"` by default.
 */
export function resolveTextVariant(props: Readonly<Record<string, unknown>>): TextNodeVariant {
  if (isTextNodeVariant(props.variant)) return props.variant;
  if (isTextNodeTone(props.tone) || typeof props.autoFit === "boolean") return "note";
  return "plain";
}

export function resolveTextTone(props: Readonly<Record<string, unknown>>): TextNodeTone {
  return isTextNodeTone(props.tone) ? props.tone : "yellow";
}

export function resolveTextNoteColors(
  variant: TextNodeVariant,
  tone: TextNodeTone,
  resolver?: TextThemeResolver,
): TextNoteThemeColors {
  if (resolver) return resolver(variant, tone);
  const palette = TEXT_NOTE_PALETTES[tone] ?? TEXT_NOTE_PALETTES.yellow;
  if (variant === "plain") {
    return {
      background: "transparent",
      border: "transparent",
      text: "#1F2937",
      skeleton: palette.skeleton,
    };
  }
  return { ...palette };
}

/**
 * Splits a single paragraph into CJK characters, whitespace runs and Latin words
 * so CJK wraps per character while English words stay intact unless wider than
 * the entire line.
 */
function tokenizeParagraph(paragraph: string): string[] {
  const tokens: string[] = [];
  let word = "";
  let space = "";
  const flushWord = () => { if (word) { tokens.push(word); word = ""; } };
  const flushSpace = () => { if (space) { tokens.push(space); space = ""; } };

  for (const ch of paragraph) {
    if (ch === " " || ch === "\t") {
      flushWord();
      space += ch;
    } else if (CJK_OR_FULLWIDTH.test(ch)) {
      flushWord();
      flushSpace();
      tokens.push(ch);
    } else {
      flushSpace();
      word += ch;
    }
  }
  flushWord();
  flushSpace();
  return tokens;
}

export function wrapTextLines(
  text: string,
  maxWidth: number,
  font: { fontSize: number; fontFamily: string; fontWeight: string | number; fontStyle: string },
  measureText: TextMeasureFn = defaultMeasureText,
): TextWrapResult {
  const limit = Math.max(1, maxWidth);
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];
  let hardBroken = false;
  let maxLineWidth = 0;

  const pushLine = (line: string) => {
    const trimmed = line.replace(/[ \t]+$/, "");
    const width = trimmed ? measureText(trimmed, font) : 0;
    if (width > maxLineWidth) maxLineWidth = width;
    lines.push(trimmed);
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      lines.push("");
      continue;
    }
    const tokens = tokenizeParagraph(paragraph);
    let current = "";

    for (const token of tokens) {
      const isSpace = /^[ \t]+$/.test(token);
      if (isSpace && current === "") continue;

      const trial = current + token;
      if (measureText(trial, font) <= limit) {
        current = trial;
        continue;
      }

      if (current !== "") {
        pushLine(current);
        current = "";
        if (isSpace) continue;
      }

      if (measureText(token, font) <= limit) {
        current = token;
        continue;
      }

      // Single token exceeds line width: break by grapheme/code point.
      const chars = Array.from(token);
      if (chars.length > 1) hardBroken = true;
      for (const ch of chars) {
        const next = current + ch;
        if (current !== "" && measureText(next, font) > limit) {
          pushLine(current);
          current = ch;
        } else {
          current = next;
        }
      }
    }

    pushLine(current);
  }

  return { lines: lines.length > 0 ? lines : [""], hardBroken, maxLineWidth };
}

function readRawStyle(props: Readonly<Record<string, unknown>>): TextNodeStyle {
  const style = props.style;
  return style && typeof style === "object" && !Array.isArray(style)
    ? (style as TextNodeStyle)
    : {};
}

function resolveLineHeightRatio(raw: unknown, variant: TextNodeVariant): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Allow legacy absolute pixel line heights (> 4) or relative multipliers (<= 4).
    return raw > 4 ? raw : raw;
  }
  return variant === "note" ? TEXT_NOTE_DEFAULTS.lineHeight : TEXT_DEFAULTS.lineHeight;
}

function resolveLineHeightPx(fontSize: number, rawLineHeight: unknown, variant: TextNodeVariant): { lineHeight: number; lineHeightPx: number } {
  if (typeof rawLineHeight === "number" && Number.isFinite(rawLineHeight) && rawLineHeight > 0) {
    if (rawLineHeight > 4) {
      const px = Math.max(fontSize, Math.round(rawLineHeight));
      return { lineHeight: px / Math.max(1, fontSize), lineHeightPx: px };
    }
    const px = Math.max(fontSize, Math.round(fontSize * rawLineHeight));
    return { lineHeight: rawLineHeight, lineHeightPx: px };
  }
  const ratio = resolveLineHeightRatio(undefined, variant);
  return { lineHeight: ratio, lineHeightPx: Math.max(fontSize, Math.round(fontSize * ratio)) };
}

export function extractTextContent(props: Readonly<Record<string, unknown>>, fallbackName?: string): string {
  const raw = props.text ?? props.content ?? props.value ?? fallbackName ?? "";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

/**
 * Computes the complete layout (wrapped lines, auto-fitted font size, integer
 * pixel line height, padding and vertical placement) shared by Pixi rendering,
 * resize policy and the inline DOM text editor.
 */
export function layoutTextNode(
  rawProps: Readonly<Record<string, unknown>>,
  box: { width: number; height: number },
  options: { measureText?: TextMeasureFn; fallbackName?: string; autoFitSizes?: readonly number[] } = {},
): TextLayoutResult {
  const measure = options.measureText ?? defaultMeasureText;
  const variant = resolveTextVariant(rawProps);
  const tone = resolveTextTone(rawProps);
  const style = readRawStyle(rawProps);
  const align: TextNodeAlign = isTextNodeAlign(rawProps.align)
    ? rawProps.align
    : isTextNodeAlign(style.align)
      ? style.align
      : "left";
  const text = extractTextContent(rawProps, options.fallbackName);

  const padding = typeof style.padding === "number" && Number.isFinite(style.padding) && style.padding >= 0
    ? Math.round(style.padding)
    : variant === "note"
      ? TEXT_NOTE_DEFAULTS.padding
      : 0;
  const borderRadius = typeof style.borderRadius === "number" && Number.isFinite(style.borderRadius) && style.borderRadius >= 0
    ? Math.round(style.borderRadius)
    : variant === "note"
      ? TEXT_NOTE_DEFAULTS.borderRadius
      : 0;

  const fontFamily = typeof style.fontFamily === "string" && style.fontFamily.trim()
    ? style.fontFamily
    : TEXT_NOTE_DEFAULTS.fontFamily;
  const fontWeight = (typeof style.fontWeight === "string" || typeof style.fontWeight === "number")
    ? style.fontWeight
    : "normal";
  const fontStyle = style.fontStyle === "italic" ? "italic" : "normal";

  const width = Number.isFinite(box.width) && box.width > 0 ? box.width : TEXT_NOTE_DEFAULTS.width;
  const height = Number.isFinite(box.height) && box.height > 0 ? box.height : TEXT_NOTE_DEFAULTS.height;
  const innerWidth = Math.max(16, width - padding * 2);
  const innerHeight = Math.max(16, height - padding * 2);

  const explicitFontSize = typeof style.fontSize === "number" && Number.isFinite(style.fontSize) && style.fontSize > 0
    ? style.fontSize
    : undefined;
  const autoFit = variant === "note" && rawProps.autoFit !== false && explicitFontSize === undefined;

  let chosenFontSize = explicitFontSize ?? (variant === "note" ? TEXT_NOTE_DEFAULTS.defaultFontSize : TEXT_NOTE_DEFAULTS.plainFontSize);
  let chosenLineHeight = resolveLineHeightPx(chosenFontSize, style.lineHeight, variant);
  let wrapped: TextWrapResult;

  if (autoFit) {
    const ladder = options.autoFitSizes?.length ? options.autoFitSizes : TEXT_NOTE_DEFAULTS.autoFitSizes;
    let fallback: { fontSize: number; lh: { lineHeight: number; lineHeightPx: number }; wrapped: TextWrapResult } | undefined;
    let selected: typeof fallback;

    for (const candidate of ladder) {
      const lh = resolveLineHeightPx(candidate, style.lineHeight, variant);
      const wrap = style.wordWrap === false
        ? { lines: text.replace(/\r\n/g, "\n").split("\n"), hardBroken: false, maxLineWidth: 0 }
        : wrapTextLines(text, innerWidth, { fontSize: candidate, fontFamily, fontWeight, fontStyle }, measure);
      const contentH = wrap.lines.length * lh.lineHeightPx;
      fallback = { fontSize: candidate, lh, wrapped: wrap };
      if (contentH <= innerHeight && !wrap.hardBroken) {
        selected = fallback;
        break;
      }
    }

    const winner = selected ?? fallback!;
    chosenFontSize = winner.fontSize;
    chosenLineHeight = winner.lh;
    wrapped = winner.wrapped;
  } else {
    wrapped = style.wordWrap === false
      ? { lines: text.replace(/\r\n/g, "\n").split("\n"), hardBroken: false, maxLineWidth: 0 }
      : wrapTextLines(text, innerWidth, { fontSize: chosenFontSize, fontFamily, fontWeight, fontStyle }, measure);
  }

  const contentHeight = wrapped.lines.length * chosenLineHeight.lineHeightPx;
  const requiredHeight = Math.ceil(contentHeight + padding * 2);
  const textY = variant === "note" && contentHeight < innerHeight
    ? padding + Math.floor((innerHeight - contentHeight) / 2)
    : padding;

  return {
    variant,
    tone,
    align,
    autoFit,
    fontSize: chosenFontSize,
    lineHeight: chosenLineHeight.lineHeight,
    lineHeightPx: chosenLineHeight.lineHeightPx,
    fontFamily,
    fontWeight,
    fontStyle,
    padding,
    borderRadius,
    innerWidth,
    innerHeight,
    lines: wrapped.lines,
    wrappedText: wrapped.lines.join("\n"),
    maxLineWidth: wrapped.maxLineWidth,
    contentHeight,
    requiredHeight,
    textY,
  };
}

function clampFontSize(value: number): number {
  const clamped = Math.max(TEXT_NOTE_DEFAULTS.minFontSize, Math.min(TEXT_NOTE_DEFAULTS.maxFontSize, value));
  return Math.round(clamped * 100) / 100;
}

function sanitizeStyle(raw: unknown): TextNodeStyle | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const clean: TextNodeStyle = {};
  if (typeof candidate.fontSize === "number" && Number.isFinite(candidate.fontSize) && candidate.fontSize > 0) clean.fontSize = candidate.fontSize;
  if (typeof candidate.lineHeight === "number" && Number.isFinite(candidate.lineHeight) && candidate.lineHeight > 0) clean.lineHeight = candidate.lineHeight;
  if (candidate.fontWeight === "normal" || candidate.fontWeight === "bold" || (typeof candidate.fontWeight === "number" && Number.isFinite(candidate.fontWeight))) {
    clean.fontWeight = candidate.fontWeight;
  }
  if (candidate.fontStyle === "normal" || candidate.fontStyle === "italic") clean.fontStyle = candidate.fontStyle;
  if (typeof candidate.fontFamily === "string" && candidate.fontFamily.trim()) clean.fontFamily = candidate.fontFamily;
  if (typeof candidate.fill === "string" || typeof candidate.fill === "number") clean.fill = candidate.fill;
  if (typeof candidate.backgroundColor === "string" || typeof candidate.backgroundColor === "number") clean.backgroundColor = candidate.backgroundColor;
  if (typeof candidate.borderColor === "string" || typeof candidate.borderColor === "number") clean.borderColor = candidate.borderColor;
  if (typeof candidate.borderRadius === "number" && Number.isFinite(candidate.borderRadius) && candidate.borderRadius >= 0) clean.borderRadius = candidate.borderRadius;
  if (typeof candidate.padding === "number" && Number.isFinite(candidate.padding) && candidate.padding >= 0) clean.padding = candidate.padding;
  if (typeof candidate.wordWrap === "boolean") clean.wordWrap = candidate.wordWrap;
  if (typeof candidate.breakWords === "boolean") clean.breakWords = candidate.breakWords;
  if (isTextNodeAlign(candidate.align)) clean.align = candidate.align;
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function isCornerHandle(handle: ResizeHandle | undefined): boolean {
  return handle === "nw" || handle === "ne" || handle === "sw" || handle === "se";
}

/**
 * Standard sticky-note and plain text `NodeTypeDefinition` (ADR 0022).
 *
 * Register this with a board or `NodeTypeRegistry` to enable sticky-note
 * defaults, auto-fit font sizing, handle-aware resizing and ADR 0021
 * `textContent` integration.
 */
export function createTextNodeDefinition(options: TextNodeDefinitionOptions = {}): NodeTypeDefinition<TextNodeProps> {
  const defaultVariant = options.defaultVariant ?? "note";
  const defaultTone = options.defaultTone ?? "yellow";
  const defaultAutoFit = options.defaultAutoFit ?? true;
  const measureText = options.measureText ?? defaultMeasureText;

  return {
    type: "text",
    version: 1,
    defaults: {
      text: "",
      variant: defaultVariant,
      tone: defaultTone,
      align: "left",
      autoFit: defaultAutoFit,
    },
    textContent: { source: "prop", key: "text" },
    validate(value): TextNodeProps {
      const candidate = (value && typeof value === "object" && !Array.isArray(value)
        ? value
        : {}) as Record<string, unknown>;
      const variant = isTextNodeVariant(candidate.variant) ? candidate.variant : defaultVariant;
      const tone = isTextNodeTone(candidate.tone) ? candidate.tone : defaultTone;
      const align = isTextNodeAlign(candidate.align) ? candidate.align : "left";
      const autoFit = typeof candidate.autoFit === "boolean" ? candidate.autoFit : defaultAutoFit;
      const style = sanitizeStyle(candidate.style);
      return {
        text: typeof candidate.text === "string" ? candidate.text : "",
        variant,
        tone,
        align,
        autoFit,
        ...(style ? { style } : {}),
      };
    },
    getBounds(node: BoardNode<TextNodeProps>) {
      return rotatedRectBounds(node);
    },
    autoSize(props, input) {
      const variant = resolveTextVariant(props);
      if (variant === "plain") {
        const fontSize = props.style?.fontSize ?? TEXT_NOTE_DEFAULTS.plainFontSize;
        const font = {
          fontSize,
          fontFamily: props.style?.fontFamily ?? TEXT_NOTE_DEFAULTS.fontFamily,
          fontWeight: props.style?.fontWeight ?? "normal",
          fontStyle: props.style?.fontStyle ?? "normal",
        };
        const natural = Math.max(
          ...props.text.replace(/\r\n/g, "\n").split("\n").map((line) => Math.ceil(measureText(line || " ", font))),
        );
        const width = Math.round(input.width ?? Math.max(TEXT_NOTE_DEFAULTS.plainMinWidth, Math.min(TEXT_DEFAULTS.maxWidth, natural + 12)));
        const layout = layoutTextNode(props, { width, height: 1 }, { measureText });
        return { width, height: Math.max(layout.lineHeightPx, layout.requiredHeight) };
      }

      const width = Math.round(Math.max(TEXT_NOTE_DEFAULTS.minWidth, input.width ?? TEXT_NOTE_DEFAULTS.width));
      const baseHeight = TEXT_NOTE_DEFAULTS.height;
      const layout = layoutTextNode(props, { width, height: baseHeight }, { measureText });
      return {
        width,
        height: Math.max(baseHeight, layout.requiredHeight),
      };
    },
    resize: {
      mode: "custom",
      resize({ node, width, height, handle }): BoardNodePatch<TextNodeProps> {
        const props = node.props;
        const variant = resolveTextVariant(props);
        const minWidth = variant === "note" ? TEXT_NOTE_DEFAULTS.minWidth : TEXT_NOTE_DEFAULTS.plainMinWidth;
        const nextWidth = Math.max(minWidth, Math.round(width));
        const nextHeight = Math.max(variant === "note" ? TEXT_NOTE_DEFAULTS.minHeight : 16, Math.round(height));

        const explicitFontSize = props.style?.fontSize;
        const autoFit = variant === "note" && props.autoFit !== false && explicitFontSize === undefined;

        if (isCornerHandle(handle) && !autoFit) {
          // Corner drag scales explicit/plain font size proportionally instead of stretching glyphs.
          const baseWidth = Math.max(1, node.width);
          const ratio = nextWidth / baseWidth;
          const currentFontSize = explicitFontSize ?? (variant === "note" ? TEXT_NOTE_DEFAULTS.defaultFontSize : TEXT_NOTE_DEFAULTS.plainFontSize);
          const nextFontSize = clampFontSize(currentFontSize * ratio);
          const nextProps: TextNodeProps = {
            ...props,
            style: { ...(props.style ?? {}), fontSize: nextFontSize },
          };
          const layout = layoutTextNode(nextProps, { width: nextWidth, height: nextHeight }, { measureText });
          return {
            width: nextWidth,
            height: variant === "note" ? Math.max(nextHeight, layout.requiredHeight) : Math.max(layout.lineHeightPx, layout.requiredHeight),
            props: nextProps,
          };
        }

        if (variant === "plain") {
          const layout = layoutTextNode(props, { width: nextWidth, height: nextHeight }, { measureText });
          return {
            width: nextWidth,
            height: Math.max(layout.lineHeightPx, layout.requiredHeight),
          };
        }

        // Sticky note: side/corner drags reflow text and auto-fit recalculates font size;
        // card height never shrinks below the minimum readable content height.
        const layout = layoutTextNode(props, { width: nextWidth, height: nextHeight }, { measureText });
        return {
          width: nextWidth,
          height: Math.max(nextHeight, layout.requiredHeight),
        };
      },
    },
  };
}
