import {
  BrowserPersistenceAdapter,
  NativeDownloadPort,
  NativeIndexedDbPort,
  NativeObjectUrlPort,
  NativeOpfsPort,
  attachConnections,
  attachDomTransformer,
  attachGrid,
  attachOverlayLayer,
  attachSelectionOverlay,
  attachSnapGuides,
  createPixiBoard,
  runBrowserAdapterContract,
} from "pixiboardjs/browser";
import { PixiBoardRenderer } from "@pixi-board/renderer-pixi";
import { runRendererAcceptanceContract } from "./renderer-contract.js";

function boardDocument(revision, marker) {
  return {
    schemaVersion: 1,
    revision,
    assets: [],
    nodes: [{
      id: "browser-node",
      type: "rect",
      typeVersion: 1,
      x: revision,
      y: 0,
      width: 20,
      height: 20,
      rotation: 0,
      zIndex: 0,
      props: { marker },
    }],
  };
}

function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.addEventListener("success", () => resolve(), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
    request.addEventListener("blocked", () => reject(new Error(`delete blocked: ${name}`)), { once: true });
  });
}

async function seedReloadContract() {
  const databaseName = `pixiboard-browser-reload-${crypto.randomUUID()}`;
  const adapter = new BrowserPersistenceAdapter({
    indexedDb: new NativeIndexedDbPort({ databaseName }),
  });
  await adapter.saveDocument({ snapshot: boardDocument(1, "before-reload"), expectedRevision: null });
  await adapter.destroy();
  return databaseName;
}

async function readReloadContract(databaseName) {
  const adapter = new BrowserPersistenceAdapter({
    indexedDb: new NativeIndexedDbPort({ databaseName }),
  });
  const restored = await adapter.loadDocument();
  await adapter.destroy();
  await deleteDatabase(databaseName);
  return restored?.snapshot.nodes[0]?.props.marker;
}

async function deleteOpfsDirectory(name) {
  const storage = navigator.storage;
  if (typeof storage.getDirectory !== "function") return;
  const root = await storage.getDirectory();
  await root.removeEntry(name, { recursive: true }).catch(() => undefined);
}

async function runNativeAdapterContract() {
  const token = crypto.randomUUID();
  const databaseName = `pixiboard-browser-full-${token}`;
  const directoryName = `pixiboard-browser-full-${token}`;
  let generation = 0;
  try {
    return await runBrowserAdapterContract({
      createAdapter: () => new BrowserPersistenceAdapter({
        indexedDb: new NativeIndexedDbPort({ databaseName }),
        opfs: new NativeOpfsPort({ directoryName }),
        objectUrls: new NativeObjectUrlPort(),
        download: new NativeDownloadPort(),
        storageKeyFactory: (id, variant) => `${id}-${variant}-${++generation}-${crypto.randomUUID()}`,
      }),
      inspectObjectUrl: async (url) => {
        const response = await fetch(url);
        const blob = await response.blob();
        return { type: blob.type, text: await blob.text() };
      },
    });
  } finally {
    await deleteDatabase(databaseName);
    await deleteOpfsDirectory(directoryName);
  }
}

async function runFocusClipboardContract() {
  const firstHost = document.createElement("div");
  const secondHost = document.createElement("div");
  document.body.append(firstHost, secondHost);
  const calls = { first: [], second: [], recreated: [] };
  const create = async (host, target) => createPixiBoard({
    headless: true,
    container: host,
    interactions: { keyboard: true, clipboard: true },
    ports: {
      events: window,
      onKeyboardEvent: (event) => target.push(`key:${event.type}`),
      onClipboardEvent: (event) => target.push(`clipboard:${event.type}`),
    },
  });
  const first = await create(firstHost, calls.first);
  const second = await create(secondHost, calls.second);
  await Promise.all([first.ready, second.ready]);

  first.focus();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  for (const type of ["copy", "cut", "paste"]) window.dispatchEvent(new Event(type));
  second.focus();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
  window.dispatchEvent(new Event("paste"));
  await second.destroy();
  window.dispatchEvent(new Event("copy"));

  const recreatedHost = document.createElement("div");
  document.body.append(recreatedHost);
  const recreated = await create(recreatedHost, calls.recreated);
  await recreated.ready;
  recreated.focus();
  window.dispatchEvent(new Event("copy"));
  await Promise.all([first.destroy(), recreated.destroy()]);
  firstHost.remove();
  secondHost.remove();
  recreatedHost.remove();
  return calls;
}

async function runPersistenceContract() {
  const databaseName = `pixiboard-browser-contract-${crypto.randomUUID()}`;
  const first = new BrowserPersistenceAdapter({
    indexedDb: new NativeIndexedDbPort({ databaseName }),
  });
  const second = new BrowserPersistenceAdapter({
    indexedDb: new NativeIndexedDbPort({ databaseName }),
  });
  await first.saveDocument({ snapshot: boardDocument(1, "initial"), expectedRevision: null });
  const [firstLoaded, secondLoaded] = await Promise.all([
    first.loadDocument(),
    second.loadDocument(),
  ]);
  const candidates = [boardDocument(2, "first-writer"), boardDocument(2, "second-writer")];
  const writes = await Promise.allSettled([
    first.saveDocument({ snapshot: candidates[0], expectedRevision: firstLoaded?.snapshot.revision ?? null }),
    second.saveDocument({ snapshot: candidates[1], expectedRevision: secondLoaded?.snapshot.revision ?? null }),
  ]);
  const winnerIndex = writes.findIndex(({ status }) => status === "fulfilled");
  const conflictResult = writes.find(({ status }) => status === "rejected");
  const conflict = conflictResult?.reason ?? {};
  const winnerMarker = candidates[winnerIndex]?.nodes[0]?.props.marker;
  await Promise.all([first.destroy(), second.destroy()]);

  const native = new NativeIndexedDbPort({ databaseName });
  let failWithQuota = true;
  const quotaPort = new Proxy(native, {
    get(target, property, receiver) {
      if (property === "saveDocument") {
        return async (...args) => {
          if (failWithQuota) {
            failWithQuota = false;
            throw new DOMException("browser contract quota", "QuotaExceededError");
          }
          return target.saveDocument(...args);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const reopened = new BrowserPersistenceAdapter({ indexedDb: quotaPort });
  const restored = await reopened.loadDocument();
  let quota = {};
  try {
    await reopened.saveDocument({ snapshot: boardDocument(3, "quota-failure"), expectedRevision: 2 });
  } catch (error) {
    quota = error;
  }
  const afterQuotaFailure = await reopened.loadDocument();
  await reopened.saveDocument({ snapshot: boardDocument(3, "quota-retry"), expectedRevision: 2 });
  await reopened.destroy();

  const verification = new BrowserPersistenceAdapter({
    indexedDb: new NativeIndexedDbPort({ databaseName }),
  });
  const final = await verification.loadDocument();
  await verification.destroy();
  await deleteDatabase(databaseName);
  return {
    conflict: {
      successfulWrites: writes.filter(({ status }) => status === "fulfilled").length,
      rejectedWrites: writes.filter(({ status }) => status === "rejected").length,
      name: conflict.name,
      expectedRevision: conflict.expectedRevision,
      actualRevision: conflict.actualRevision,
    },
    quota: {
      name: quota.name,
      retryable: quota.retryable,
      causeName: quota.cause?.name,
    },
    winnerMarker,
    restoredMarker: restored?.snapshot.nodes[0]?.props.marker,
    afterQuotaMarker: afterQuotaFailure?.snapshot.nodes[0]?.props.marker,
    finalMarker: final?.snapshot.nodes[0]?.props.marker,
  };
}

function displayObject() {
  return {
    children: [],
    addChild(child) { this.children.push(child); },
    removeChild(child) { this.children = this.children.filter((item) => item !== child); },
    destroy() { this.children = []; },
  };
}

const viewFactory = {
  createContainer: displayObject,
  createRect: displayObject,
  createImage: displayObject,
  createText: displayObject,
};

function webGlApplication(onContext, { failInit = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  document.body.append(canvas);
  return {
    canvas,
    stage: displayObject(),
    init() {
      if (failInit) throw new Error("injected renderer failure");
      const context = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (context === null) throw new Error("Chromium WebGL context is unavailable");
      onContext(context);
    },
    destroy() { canvas.remove(); },
  };
}

async function createHealthyRenderer(onContext) {
  const renderer = new PixiBoardRenderer({
    viewFactory,
    applicationFactory: () => webGlApplication(onContext),
  });
  await renderer.init();
  return renderer;
}

async function runWebGlRecoveryContract() {
  const snapshot = boardDocument(1, "webgl-recovery");
  let firstContext;
  const first = await createHealthyRenderer((context) => { firstContext = context; });
  await first.rebuild(snapshot);
  const canvas = firstContext.canvas;
  const extension = firstContext.getExtension("WEBGL_lose_context");
  if (extension === null) {
    await first.destroy();
    return {
      contextResult: { supported: false, reason: "WEBGL_lose_context is unavailable" },
      failureResult: undefined,
    };
  }
  const lost = new Promise((resolve) => {
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      resolve(event.defaultPrevented);
    }, { once: true });
  });
  extension.loseContext();
  const defaultPrevented = await lost;
  await first.destroy();

  let replacementContexts = 0;
  const replacement = await createHealthyRenderer(() => { replacementContexts++; });
  await replacement.rebuild(snapshot);
  const contextResult = {
    supported: true,
    defaultPrevented,
    replacementContexts,
    activeAfterRecovery: replacement.activeViews.has("browser-node"),
  };
  await replacement.destroy();

  const failed = new PixiBoardRenderer({
    viewFactory,
    applicationFactory: () => webGlApplication(() => undefined, { failInit: true }),
  });
  let initialError = "";
  try {
    await failed.init();
  } catch (error) {
    initialError = error.message;
  }
  await failed.destroy();
  const recovered = await createHealthyRenderer(() => undefined);
  await recovered.rebuild(boardDocument(1, "renderer-recovered"));
  const failureResult = {
    initialError,
    activeAfterRecovery: recovered.activeViews.has("browser-node"),
  };
  await recovered.destroy();
  return { contextResult, failureResult };
}

/**
 * Exercises the DOM overlay layer in a real browser: pooling across pans,
 * transform-based positioning, declutter, candidate culling and teardown.
 * These are the parts that only a live DOM can prove.
 */
async function runOverlayLayerContract() {
  const host = document.createElement("div");
  host.style.position = "relative";
  host.style.width = "400px";
  host.style.height = "300px";
  document.body.append(host);
  const container = document.createElement("div");
  container.style.position = "absolute";
  container.style.inset = "0";
  container.style.pointerEvents = "none";
  host.append(container);

  const board = await createPixiBoard({ headless: true, container: host });
  await board.ready;
  // Node data types are host-registered; the overlay layer resolves bounds
  // through the same registry the renderer culls with.
  await board.nodeTypes.register({
    type: "overlay.card",
    version: 1,
    defaults: { label: "" },
    validate: (value) => ({ label: String(value?.label ?? "") }),
    getBounds: (node) => ({
      minX: node.x,
      minY: node.y,
      maxX: node.x + node.width,
      maxY: node.y + node.height,
    }),
  });
  const nodeIds = [];
  for (let index = 0; index < 5; index++) {
    const handle = await board.nodes.create({
      type: "overlay.card",
      x: index * 100,
      y: 0,
      width: 40,
      height: 20,
      props: { label: `node-${index}` },
    });
    nodeIds.push(handle.id);
  }

  let renders = 0;
  let candidates;
  // Synchronous scheduling keeps the contract deterministic; the rAF batching
  // itself is covered by the "one flush per frame" assertion below.
  const layer = attachOverlayLayer(board, {
    container,
    candidates: () => candidates,
    item: (node) => ({
      anchor: "bottom-left",
      offset: { x: 0, y: 6 },
      scale: { mode: "clamped", min: 0.5, max: 2 },
      declutter: { minScale: 0.2, collapseBelowScale: 0.6 },
      data: node.props.label,
    }),
    render: ({ element, placement }) => {
      renders++;
      element.textContent = String(placement.data);
    },
    schedule: (callback) => { callback(); return () => undefined; },
  });
  layer.flush();

  const elementsFor = () => [...container.children];
  const initial = elementsFor();
  const initialTransforms = initial.map((element) => element.style.transform);

  // Positioning must go through transform, never left/top: writing those per
  // frame forces layout for every item.
  const usesTransformOnly = initial.every((element) => (
    element.style.transform.startsWith("translate3d(") &&
    (element.style.left === "0px" || element.style.left === "0") &&
    (element.style.top === "0px" || element.style.top === "0")
  ));

  // A pan must move existing elements, not rebuild the subtree.
  board.viewport.panBy(25, 10);
  layer.flush();
  const afterPan = elementsFor();
  const pooledAcrossPan = afterPan.length === initial.length &&
    afterPan.every((element, index) => element === initial[index]);
  const movedAcrossPan = afterPan.every((element, index) => element.style.transform !== initialTransforms[index]);

  // Zooming out past collapseBelowScale marks items collapsed; past minScale
  // they leave the DOM entirely.
  board.viewport.set({ scale: 0.5, offset: { x: 0, y: 0 } });
  layer.flush();
  const collapsedCount = elementsFor().filter((element) => (
    element.className.includes("pixiboard-overlay-item-collapsed")
  )).length;
  const scaledWhenClamped = elementsFor().every((element) => element.style.transform.includes("scale(0.5)"));

  board.viewport.set({ scale: 0.1, offset: { x: 0, y: 0 } });
  layer.flush();
  const hiddenBelowMinScale = elementsFor().length;

  board.viewport.set({ scale: 1, offset: { x: 0, y: 0 } });
  layer.flush();
  const restoredAfterZoomBack = elementsFor().length;
  // Elements come back from the pool rather than being freshly allocated.
  const reusedFromPool = elementsFor().every((element) => initial.includes(element));

  // Candidate culling: only the listed ids get elements. An undefined result
  // must mean "no culling information", not "nothing visible".
  candidates = nodeIds.slice(0, 2);
  layer.refresh();
  layer.flush();
  const culledCount = elementsFor().length;
  candidates = undefined;
  layer.refresh();
  layer.flush();
  const unculledCount = elementsFor().length;

  // Default culling: with no `candidates` option the layer follows the board's
  // own visible set, which on a headless board is "unknown" — and unknown has
  // to render everything rather than nothing.
  const defaultCulled = attachOverlayLayer(board, {
    container,
    item: () => ({}),
    render: () => undefined,
    schedule: (callback) => { callback(); return () => undefined; },
  });
  defaultCulled.flush();
  const defaultCandidateCount = defaultCulled.size();
  const boardReportsNoCulling = board.visibleNodeIds() === undefined;
  defaultCulled.destroy();

  // Batching: several invalidations in one frame collapse into one flush.
  let framed = 0;
  let pending;
  const batched = attachOverlayLayer(board, {
    container,
    item: () => ({}),
    render: () => { framed++; },
    schedule: (callback) => { pending = callback; return () => { pending = undefined; }; },
  });
  framed = 0;
  batched.refresh();
  batched.refresh();
  batched.refresh();
  pending?.();
  const rendersPerFrame = framed;
  batched.destroy();

  const beforeDestroy = elementsFor().length;
  layer.destroy();
  const afterDestroy = elementsFor().length;
  // A destroyed layer must also stop reacting to the board.
  board.viewport.panBy(10, 10);
  const afterDestroyPan = elementsFor().length;

  await board.destroy();
  host.remove();

  return {
    usesTransformOnly,
    pooledAcrossPan,
    movedAcrossPan,
    collapsedCount,
    scaledWhenClamped,
    hiddenBelowMinScale,
    restoredAfterZoomBack,
    reusedFromPool,
    culledCount,
    unculledCount,
    defaultCandidateCount,
    boardReportsNoCulling,
    rendersPerFrame,
    renderedAtLeastOnce: renders > 0,
    beforeDestroy,
    afterDestroy,
    afterDestroyPan,
  };
}

// Connection drags released on empty canvas reach the host through onDropOnEmpty;
// releases on a node still create an edge, and short port clicks do nothing.
async function runConnectionDropContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:640px;height:400px;";
  document.body.append(host);
  const board = await createPixiBoard({ container: host });
  await board.ready;
  board.viewport.set({ scale: 1, offset: { x: 0, y: 0 } });
  await board.nodeTypes.register({
    type: "drop.card",
    version: 1,
    defaults: {},
    validate: () => ({}),
    getBounds: (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
  });
  await board.nodeTypes.register({
    type: "drop.frame",
    version: 1,
    isContainer: true,
    defaults: {},
    validate: () => ({}),
    getBounds: (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
  });
  const source = await board.nodes.create({ type: "drop.card", x: 40, y: 40, width: 100, height: 60, props: {} });
  const target = await board.nodes.create({ type: "drop.card", x: 400, y: 40, width: 100, height: 60, props: {} });
  // A container that rejects connections (empty interior = empty canvas) and one that accepts them.
  const closedFrame = await board.nodes.create({ type: "drop.frame", x: 150, y: 140, width: 200, height: 100, props: {} });
  const openFrame = await board.nodes.create({ type: "drop.frame", x: 400, y: 260, width: 160, height: 100, props: {} });
  const drops = [];
  const connections = await attachConnections(board, {
    surface: host, enabled: true, persistSettings: false,
    canConnect: (_sourceId, targetId) => targetId !== closedFrame.id,
    onDropOnEmpty: (info) => drops.push(info),
  });
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const surface = host.querySelector("canvas") ?? host;
  const fire = (element, type, x, y) => element.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y,
    pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : (type === "pointerdown" ? 1 : 0),
  }));
  const port = () => document.querySelector(".pixiboard-connection-port");
  const drag = async (endX, endY, { releaseOn } = {}) => {
    fire(surface, "pointermove", 90, 70); // hover the source node to reveal its port
    await frame(); await frame();
    const handle = port();
    const box = handle.getBoundingClientRect();
    const start = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    fire(handle, "pointerdown", start.x, start.y);
    fire(surface, "pointermove", (start.x + endX) / 2, (start.y + endY) / 2);
    fire(surface, "pointermove", endX, endY);
    fire(releaseOn ?? surface, "pointerup", endX, endY);
    await frame(); await frame();
    return { portVisible: handle.style.display !== "none", start };
  };

  const empty = await drag(300, 300);
  const afterEmpty = { drops: drops.length, edges: connections.list().length };
  const dropped = drops[0];
  await drag(450, 70); // onto the target node
  const afterNode = { drops: drops.length, edges: connections.list().map((edge) => [edge.source, edge.target]) };
  const startPort = empty.start;
  await drag(startPort.x + 2, startPort.y + 1); // a click on the port, not a drag
  const afterClick = drops.length;
  const outside = document.createElement("button");
  outside.style.cssText = "position:fixed;left:700px;top:300px;width:40px;height:40px;";
  document.body.append(outside);
  await drag(710, 310, { releaseOn: outside }); // released outside the surface, over host UI
  const afterOutside = drops.length;
  outside.remove();
  await drag(250, 190); // inside a container that rejects the connection
  const intoClosedFrame = { drops: drops.length, edges: connections.list().length, dropped: drops.at(-1) };
  await drag(480, 310); // inside a container that accepts the connection
  const intoOpenFrame = { drops: drops.length, edges: connections.list().map((edge) => [edge.source, edge.target]) };

  connections.destroy();
  await board.destroy();
  host.remove();
  return {
    sourceId: source.id,
    targetId: target.id,
    dropped,
    afterEmpty,
    afterNode,
    afterClick,
    afterOutside,
    closedFrameId: closedFrame.id,
    openFrameId: openFrame.id,
    intoClosedFrame,
    intoOpenFrame,
  };
}

// Agent-first SDK surface (ADR 0017 / 0018): connections live in core, removed
// overlays can leave an exit copy for CSS, and the viewport animates and yields.
async function runAgentFirstBrowserContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:640px;height:400px;";
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;";
  host.append(overlay);
  document.body.append(host);
  const board = await createPixiBoard({ container: host });
  await board.ready;
  board.viewport.set({ scale: 1, offset: { x: 0, y: 0 } });
  await board.nodeTypes.register({
    type: "agent.card", version: 1, defaults: {}, validate: () => ({}),
    getBounds: (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
  });
  const a = await board.nodes.create({ type: "agent.card", x: 40, y: 40, width: 100, height: 60, props: {} });
  const b = await board.nodes.create({ type: "agent.card", x: 400, y: 40, width: 100, height: 60, props: {} });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const leaving = (selector) => document.querySelectorAll(`${selector}[data-state="leaving"]`).length;

  const connections = await attachConnections(board, { surface: host, overlay: host, enabled: true, persistSettings: false, animation: { reveal: 200, retract: 200 }, exitDuration: 200 });
  const selection = attachSelectionOverlay(board, { container: overlay, exitDuration: 200 });
  const transformer = attachDomTransformer(board, { overlay, surface: host, exitDuration: 200 });

  // Connections: created through core, visible to the browser controller.
  const edge = board.connections.create({ source: a.id, target: b.id });
  await frame(); await frame();
  const linked = { core: board.connections.list().length, controller: connections.list().length, edgeId: edge.id };

  // Exit copies for the outline and handles when the selection clears.
  board.selection.set([a.id]);
  await frame(); await frame();
  const selected = { outlines: document.querySelectorAll(".pixiboard-selection-outline").length, handles: [...document.querySelectorAll(".pixiboard-handle")].filter((el) => el.style.display !== "none").length };
  board.selection.set([]);
  await frame(); await frame();
  const justDeselected = { outlines: leaving(".pixiboard-selection-outline"), handles: leaving(".pixiboard-handle") };
  await sleep(260);
  const afterExit = { outlines: leaving(".pixiboard-selection-outline"), handles: leaving(".pixiboard-handle") };

  // Connection port exit copy.
  const surface = host.querySelector("canvas") ?? host;
  const move = (x, y) => surface.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse" }));
  move(90, 70); await frame(); await frame();
  const portShown = document.querySelector(".pixiboard-connection-port:not([data-state])")?.style.display === "block";
  move(300, 300); await frame(); await frame();
  const portLeaving = leaving(".pixiboard-connection-port");

  // Deleting a node retracts and removes its connection without errors.
  await board.nodes.remove(b.id);
  await sleep(260);
  const afterRemove = { core: board.connections.list().length, controller: connections.list().length };

  // Viewport animation: intermediate frames, exact landing, yields to other moves.
  const target = { scale: 2, offset: { x: 50, y: 30 } };
  const animation = board.viewport.animateTo(target, { duration: 200 });
  await frame(); await frame(); await frame();
  const midScale = board.viewport.get().scale;
  const completed = await animation.finished;
  const landed = board.viewport.get();
  const second = board.viewport.animateTo({ scale: 0.5, offset: { x: 0, y: 0 } }, { duration: 400 });
  await frame(); await frame();
  board.viewport.panBy(40, 0);
  const interrupted = await second.finished;

  transformer.destroy?.();
  selection.destroy();
  connections.destroy();
  await board.destroy();
  host.remove();
  return { linked, selected, justDeselected, afterExit, portShown, portLeaving, afterRemove, midScale, completed, landed, interrupted };
}

async function runSnappingBrowserContract() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:640px;height:400px;";
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;";
  host.append(overlay);
  document.body.append(host);
  const board = await createPixiBoard({ container: host, snapping: { mode: "bounds" } });
  await board.ready;
  board.viewport.set({ scale: 1, offset: { x: 0, y: 0 } });
  await board.nodeTypes.register({
    type: "snap.card", version: 1, defaults: {}, validate: () => ({}),
    getBounds: (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
  });
  const a = await board.nodes.create({ type: "snap.card", x: 40, y: 40, width: 100, height: 60, props: {} });
  const b = await board.nodes.create({ type: "snap.card", x: 300, y: 200, width: 80, height: 40, props: {} });
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Grid background: CSS only, follows zoom levels, restores on "none" / destroy.
  host.style.backgroundColor = "rgb(250, 250, 250)";
  const grid = attachGrid(board, { container: host });
  const gridDots = { image: host.style.backgroundImage.startsWith("radial-gradient"), size: host.style.backgroundSize };
  board.viewport.set({ scale: 0.5, offset: { x: 7, y: 0 } });
  const gridZoomed = { size: host.style.backgroundSize, position: host.style.backgroundPosition };
  grid.setMode("lines");
  const gridLines = host.style.backgroundImage.split("linear-gradient").length - 1;
  grid.setMode("none");
  const gridNone = { image: host.style.backgroundImage, color: host.style.backgroundColor };
  grid.destroy();
  board.viewport.set({ scale: 1, offset: { x: 0, y: 0 } });

  // Move session + guides overlay: snap, draw, release, clear, one undo step.
  const guides = attachSnapGuides(board, { container: overlay });
  const visibleGuides = () => [...overlay.querySelectorAll(".pixiboard-snap-guide")].filter((el) => el.style.display !== "none");
  const move = board.transform.beginMove([b.id]);
  const snapped = move.update({ x: -256, y: 0 }); // left edge 44 → 40
  await frame();
  const drawn = visibleGuides().map((el) => ({ axis: el.dataset.axis, left: el.style.left }));
  const released = move.update({ x: -230, y: 0 });
  await frame();
  const afterRelease = visibleGuides().length;
  move.update({ x: -256, y: 0 });
  move.commit();
  await frame();
  const afterCommit = { guides: visibleGuides().length, x: board.nodes.get(b.id).x };
  board.history.undo();
  const afterUndo = board.nodes.get(b.id).x;

  // Motion preference: reduce skips exit copies and viewport animation.
  board.motion.set("reduce");
  const selection = attachSelectionOverlay(board, { container: overlay, exitDuration: 200 });
  board.selection.set([a.id]);
  await frame(); await frame();
  board.selection.set([]);
  await frame(); await frame();
  const reducedLeaving = document.querySelectorAll('.pixiboard-selection-outline[data-state="leaving"]').length;
  const jump = board.viewport.animateTo({ scale: 2, offset: { x: 10, y: 10 } }, { duration: 400 });
  const jumpedScale = board.viewport.get().scale;
  const jumpResult = await jump.finished;
  board.motion.set("full");
  board.selection.set([a.id]);
  await frame(); await frame();
  board.selection.set([]);
  await frame(); await frame();
  const fullLeaving = document.querySelectorAll('.pixiboard-selection-outline[data-state="leaving"]').length;
  await sleep(240);

  selection.destroy();
  guides.destroy();
  await board.destroy();
  host.remove();
  return {
    gridDots, gridZoomed, gridLines, gridNone,
    snapped, drawn, releasedDelta: released.delta, afterRelease, afterCommit, afterUndo,
    reducedLeaving, jumpedScale, jumpResult, fullLeaving,
  };
}

export const browserContracts = {
  seedReloadContract,
  readReloadContract,
  runNativeAdapterContract,
  runFocusClipboardContract,
  runPersistenceContract,
  runWebGlRecoveryContract,
  runRendererAcceptanceContract,
  runOverlayLayerContract,
  runConnectionDropContract,
  runAgentFirstBrowserContract,
  runSnappingBrowserContract,
};
