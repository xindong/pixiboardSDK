import {
  layoutTextNode,
  resolveTextNoteColors,
  type TextNodeProps,
  type TextThemeResolver,
} from "@pixi-board/core";
import type { PixiBoard } from "./types";

export type TextEditorOptions = {
  /** Positioned container aligned with the canvas (typically `pointer-events: none`). */
  container: HTMLElement;
  /** Optional theme override; defaults to `board.text.getTheme()`. */
  textTheme?: TextThemeResolver;
  /** Extra CSS class applied to the active `<textarea>`. */
  className?: string;
  /** ARIA label applied to the `<textarea>`. Defaults to `"Edit text"`. */
  ariaLabel?: string;
  /** Called right after an inline editor opens for a node. */
  onOpen?(nodeId: string): void;
  /** Called right after an inline editor closes. */
  onClose?(nodeId: string, committed: boolean): void;
};

export type TextEditorOpenOptions = {
  /** Select the existing text when opening. Defaults to `false` (places caret at end). */
  selectAll?: boolean;
};

export type TextEditorController = {
  /** Opens the inline editor for a `text` node. Returns false when the node cannot be edited. */
  open(nodeId: string, options?: TextEditorOpenOptions): boolean;
  /** Closes the active editor, committing changes by default. */
  close(options?: { commit?: boolean }): void;
  /** The node currently being edited, or undefined. */
  activeNodeId(): string | undefined;
  /** Tears down the active editor and subscriptions. */
  destroy(): void;
};

function toCssColor(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return `#${Math.max(0, Math.round(value)).toString(16).padStart(6, "0")}`;
  }
  return fallback;
}

/**
 * Attaches an inline `<textarea>` editor aligned 1:1 with the Pixi native text
 * and sticky-note renderer (ADR 0022).
 *
 * While editing, only the underlying Pixi glyph object is hidden via
 * `board.text.setEditingNode(nodeId)`; the Pixi sticky-note card backdrop stays
 * visible and grows live as the user types.
 */
export function attachTextEditor(board: PixiBoard, options: TextEditorOptions): TextEditorController {
  let destroyed = false;
  let sequence = 0;

  type ActiveSession = {
    nodeId: string;
    editor: HTMLTextAreaElement;
    initialText: string;
    initialHeight: number;
    baseHeight: number;
    coalesceKey: string;
    composing: boolean;
    mutatedHeight: boolean;
    disposers: Array<() => void>;
  };

  let active: ActiveSession | undefined;

  const syncLayout = (session: ActiveSession, allowHeightSync: boolean): void => {
    const node = board.nodes.get<TextNodeProps>(session.nodeId);
    if (!node || node.type !== "text") {
      close({ commit: false });
      return;
    }

    const draftText = session.editor.value.replace(/\r\n/g, "\n");
    const draftProps: TextNodeProps = { ...node.props, text: draftText };
    const measured = layoutTextNode(draftProps, { width: node.width, height: session.baseHeight }, { fallbackName: node.name });
    const targetHeight = measured.variant === "note"
      ? Math.max(session.baseHeight, measured.requiredHeight)
      : Math.max(measured.lineHeightPx, measured.requiredHeight);

    if (allowHeightSync && Math.abs(targetHeight - node.height) >= 1) {
      session.mutatedHeight = true;
      board.transaction("Edit text", () => {
        board.nodes.update<TextNodeProps>(session.nodeId, { height: targetHeight });
      }, { origin: "ui", coalesceKey: session.coalesceKey });
    }

    const currentHeight = allowHeightSync ? targetHeight : node.height;
    const layout = layoutTextNode(draftProps, { width: node.width, height: currentHeight }, { fallbackName: node.name });
    const theme = options.textTheme ?? board.text.getTheme();
    const colors = resolveTextNoteColors(layout.variant, layout.tone, theme);
    const fill = toCssColor(draftProps.style?.fill, colors.text);

    const screen = board.viewport.toScreen({ x: node.x, y: node.y });
    const scale = board.viewport.get().scale;
    const { style } = session.editor;
    style.width = `${layout.innerWidth}px`;
    style.height = `${Math.max(layout.lineHeightPx, layout.contentHeight + layout.lineHeightPx)}px`;
    style.fontFamily = layout.fontFamily;
    style.fontSize = `${layout.fontSize}px`;
    style.fontWeight = String(layout.fontWeight);
    style.fontStyle = layout.fontStyle;
    style.lineHeight = `${layout.lineHeightPx}px`;
    style.textAlign = layout.align;
    style.color = fill;
    style.caretColor = fill;
    // Project in the node's own rotated world frame so zoom never triggers browser
    // minimum-font-size reflow divergence and rotated notes align pixel-for-pixel.
    style.transform = `translate3d(${screen.x}px, ${screen.y}px, 0) scale(${scale}) rotate(${node.rotation}rad) translate(${layout.padding}px, ${layout.textY}px)`;
  };

  const close = (closeOptions: { commit?: boolean } = {}): void => {
    const session = active;
    if (!session) return;
    active = undefined;
    const commit = closeOptions.commit !== false;

    for (const dispose of session.disposers) dispose();
    session.editor.remove();

    const current = board.nodes.get<TextNodeProps>(session.nodeId);
    let committed = false;

    if (current && current.type === "text" && !board.signal.aborted) {
      if (commit) {
        const text = session.editor.value.replace(/\r\n/g, "\n");
        const nextProps: TextNodeProps = { ...current.props, text };
        const layout = layoutTextNode(nextProps, { width: current.width, height: session.baseHeight }, { fallbackName: current.name });
        const targetHeight = layout.variant === "note"
          ? Math.max(session.baseHeight, layout.requiredHeight)
          : Math.max(layout.lineHeightPx, layout.requiredHeight);
        if (text !== session.initialText || Math.abs(targetHeight - current.height) >= 1) {
          committed = true;
          board.transaction("Edit text", () => {
            board.nodes.update<TextNodeProps>(session.nodeId, {
              height: targetHeight,
              props: nextProps,
            });
          }, { origin: "ui", coalesceKey: session.coalesceKey });
        }
      } else if (session.mutatedHeight && Math.abs(current.height - session.initialHeight) >= 1) {
        board.transaction("Edit text", () => {
          board.nodes.update<TextNodeProps>(session.nodeId, { height: session.initialHeight });
        }, { origin: "ui", coalesceKey: session.coalesceKey });
      }
    }

    board.text.setEditingNode(undefined);
    options.onClose?.(session.nodeId, committed);
    if (!destroyed && !board.signal.aborted) {
      try { board.focus(); } catch { /* board may have destroyed concurrently */ }
    }
  };

  const open = (nodeId: string, openOptions: TextEditorOpenOptions = {}): boolean => {
    if (destroyed || board.signal.aborted) return false;
    if (active?.nodeId === nodeId) {
      active.editor.focus();
      return true;
    }
    if (active) close({ commit: true });

    const node = board.nodes.get<TextNodeProps>(nodeId);
    if (!node || node.type !== "text" || node.locked === true) return false;

    const initialText = typeof node.props.text === "string" ? node.props.text : "";
    const initialLayout = layoutTextNode(node.props, { width: node.width, height: node.height }, { fallbackName: node.name });
    const baseHeight = initialLayout.variant === "note" ? node.height : initialLayout.lineHeightPx;

    const editor = document.createElement("textarea");
    editor.dataset.pixiboardTextEditor = nodeId;
    editor.className = options.className ? `pixiboard-text-editor ${options.className}` : "pixiboard-text-editor";
    editor.value = initialText;
    editor.wrap = "soft";
    editor.spellcheck = false;
    editor.setAttribute("aria-label", options.ariaLabel ?? "Edit text");
    editor.style.cssText = [
      "position:absolute",
      "left:0",
      "top:0",
      "margin:0",
      "padding:0",
      "border:0",
      "outline:none",
      "background:transparent",
      "resize:none",
      "overflow:hidden",
      "box-sizing:border-box",
      "transform-origin:0 0",
      "pointer-events:auto",
      "white-space:pre-wrap",
      "word-break:break-word",
    ].join(";");

    const session: ActiveSession = {
      nodeId,
      editor,
      initialText,
      initialHeight: node.height,
      baseHeight,
      coalesceKey: `text-edit:${nodeId}:${++sequence}`,
      composing: false,
      mutatedHeight: false,
      disposers: [],
    };
    active = session;

    const onCompositionStart = () => { session.composing = true; };
    const onCompositionEnd = () => {
      session.composing = false;
      if (active === session) syncLayout(session, true);
    };
    const onInput = () => {
      if (active === session) syncLayout(session, true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (session.composing || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close({ commit: false });
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        close({ commit: true });
      }
    };
    const onBlur = () => {
      if (active === session) close({ commit: true });
    };
    const stopPropagation = (event: Event) => event.stopPropagation();

    editor.addEventListener("compositionstart", onCompositionStart);
    editor.addEventListener("compositionend", onCompositionEnd);
    editor.addEventListener("input", onInput);
    editor.addEventListener("keydown", onKeyDown);
    editor.addEventListener("blur", onBlur);
    editor.addEventListener("pointerdown", stopPropagation);

    const disposeViewport = board.on("viewport:change", () => {
      if (active === session) syncLayout(session, false);
    });
    const disposeChange = board.on("change", () => {
      if (active !== session) return;
      if (!board.nodes.get(session.nodeId)) close({ commit: false });
      else syncLayout(session, false);
    });

    session.disposers.push(
      () => editor.removeEventListener("compositionstart", onCompositionStart),
      () => editor.removeEventListener("compositionend", onCompositionEnd),
      () => editor.removeEventListener("input", onInput),
      () => editor.removeEventListener("keydown", onKeyDown),
      () => editor.removeEventListener("blur", onBlur),
      () => editor.removeEventListener("pointerdown", stopPropagation),
      disposeViewport,
      disposeChange,
    );

    board.text.setEditingNode(nodeId);
    options.container.appendChild(editor);
    syncLayout(session, false);
    editor.focus();
    if (openOptions.selectAll) {
      editor.select();
    } else {
      const end = editor.value.length;
      editor.setSelectionRange(end, end);
    }
    options.onOpen?.(nodeId);
    return true;
  };

  const onBoardAbort = () => destroy();
  board.signal.addEventListener("abort", onBoardAbort, { once: true });

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    board.signal.removeEventListener("abort", onBoardAbort);
    close({ commit: false });
  };

  return {
    open,
    close,
    activeNodeId: () => active?.nodeId,
    destroy,
  };
}
