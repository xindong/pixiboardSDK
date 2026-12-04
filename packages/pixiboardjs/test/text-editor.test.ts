import { afterEach, describe, expect, it, vi } from "vitest";
import { createPixiBoard, createTextNodeDefinition, type RuntimeRenderer, type TextNodeProps } from "../src/index";
import { attachTextEditor } from "../src/browser";

function createFakeTextarea() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  let parent: any;
  const el: any = {
    tagName: "TEXTAREA",
    dataset: {},
    className: "",
    value: "",
    wrap: "",
    spellcheck: false,
    style: { cssText: "" },
    attrs: {} as Record<string, string>,
    focused: false,
    selected: false,
    selection: [0, 0] as [number, number],
    setAttribute(name: string, value: string) { this.attrs[name] = value; },
    addEventListener(type: string, fn: (...args: any[]) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (...args: any[]) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: Record<string, unknown> = {}) {
      const payload = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...event };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(payload);
      return payload;
    },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    setSelectionRange(start: number, end: number) { this.selection = [start, end]; },
    remove() {
      if (parent) parent.children = parent.children.filter((c: any) => c !== el);
      parent = undefined;
    },
    _attach(p: any) { parent = p; },
  };
  return el;
}

function createFakeContainer() {
  const container: any = {
    children: [] as any[],
    appendChild(child: any) {
      this.children.push(child);
      child._attach?.(this);
      return child;
    },
    focus: vi.fn(),
  };
  return container;
}

const originalDocument = globalThis.document;

afterEach(() => {
  (globalThis as any).document = originalDocument;
});

describe("attachTextEditor & board.text coordination (ADR 0022)", () => {
  it("hides Pixi text glyphs while editing, grows sticky note height live, respects IME, and commits in one undo step", async () => {
    const createdEditors: any[] = [];
    (globalThis as any).document = {
      createElement(tag: string) {
        if (tag === "textarea") {
          const ed = createFakeTextarea();
          createdEditors.push(ed);
          return ed;
        }
        return { getContext: () => null };
      },
    };

    const editingHistory: Array<string | undefined> = [];
    const themeSpy = vi.fn();
    const fakeRenderer: RuntimeRenderer = {
      init: async () => {},
      rebuild: async () => {},
      apply: async () => "applied",
      setEditingTextNode: (id) => { editingHistory.push(id); },
      setTextTheme: themeSpy,
      destroy: async () => {},
    };

    const container = createFakeContainer();
    const board = await createPixiBoard({
      container: container as unknown as HTMLElement,
      rendererFactory: () => fakeRenderer,
    });
    await board.nodeTypes.register(createTextNodeDefinition());

    const created = await board.nodes.create<TextNodeProps>({
      id: "note-1",
      type: "text",
      x: 40,
      y: 60,
      width: 260,
      height: 220,
      props: { text: "短句", variant: "note", tone: "yellow", autoFit: true },
    });

    const theme = () => ({ background: "#111", border: "#222", text: "#eee", skeleton: "#444" });
    board.text.setTheme(theme);
    expect(themeSpy).toHaveBeenCalledWith(theme);

    const editor = attachTextEditor(board, { container, textTheme: theme });
    expect(editor.open(created.id)).toBe(true);
    expect(editor.activeNodeId()).toBe("note-1");
    expect(editingHistory).toEqual(["note-1"]);
    expect(container.children).toHaveLength(1);

    const textarea = createdEditors[0];
    expect(textarea.style.fontSize).toBe("44px");
    expect(textarea.style.color).toBe("#eee");

    // IME composing Escape must not cancel editing.
    textarea.dispatch("compositionstart");
    textarea.dispatch("keydown", { key: "Escape", isComposing: true });
    expect(editor.activeNodeId()).toBe("note-1");
    textarea.dispatch("compositionend");

    // Typing a long note shrinks auto-fit fontSize to the readable floor and grows card height live.
    textarea.value = "很长的便签正文用于验证自动缩小字号并在超出便签高度时自动向下撑开卡片，".repeat(12);
    textarea.dispatch("input");
    expect(textarea.style.fontSize).toBe("18px");
    expect(board.nodes.get<TextNodeProps>("note-1")!.height).toBeGreaterThan(220);

    // Cmd+Enter commits and restores Pixi text layer visibility.
    textarea.dispatch("keydown", { key: "Enter", metaKey: true });
    expect(editor.activeNodeId()).toBeUndefined();
    expect(editingHistory).toEqual(["note-1", undefined]);
    expect(board.nodes.get<TextNodeProps>("note-1")!.props.text).toBe(textarea.value);

    // Coalesced editing undoes cleanly in a single step.
    board.history.undo();
    expect(board.nodes.get<TextNodeProps>("note-1")!.props.text).toBe("短句");
    expect(board.nodes.get<TextNodeProps>("note-1")!.height).toBe(220);

    editor.destroy();
    await board.destroy();
  });

  it("restores card height on Escape cancel", async () => {
    const createdEditors: any[] = [];
    (globalThis as any).document = {
      createElement(tag: string) {
        if (tag === "textarea") {
          const ed = createFakeTextarea();
          createdEditors.push(ed);
          return ed;
        }
        return { getContext: () => null };
      },
    };

    const container = createFakeContainer();
    const board = await createPixiBoard({ headless: true });
    await board.nodeTypes.register(createTextNodeDefinition());
    await board.nodes.create<TextNodeProps>({
      id: "note-cancel",
      type: "text",
      x: 0,
      y: 0,
      width: 260,
      height: 220,
      props: { text: "原文", variant: "note", autoFit: true },
    });

    const editor = attachTextEditor(board, { container });
    editor.open("note-cancel");
    const textarea = createdEditors[0];
    textarea.value = "临时输入超长文字".repeat(40);
    textarea.dispatch("input");
    expect(board.nodes.get("note-cancel")!.height).toBeGreaterThan(220);

    textarea.dispatch("keydown", { key: "Escape" });
    expect(board.nodes.get<TextNodeProps>("note-cancel")!.props.text).toBe("原文");
    expect(board.nodes.get("note-cancel")!.height).toBe(220);

    editor.destroy();
    await board.destroy();
  });
});
