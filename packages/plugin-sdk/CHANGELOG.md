# Changelog

## 0.1.0-alpha.15

## 0.1.0-alpha.14

## 0.1.0-alpha.13

## 0.1.0-alpha.12

## 0.1.0-alpha.11

## 0.1.0-alpha.10

## 0.1.0-alpha.9

## 0.1.0-alpha.8

## 0.1.0-alpha.7

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- Add validated content-addressed preview variants, shared preview state and stable viewport/reset sizing helpers, and a host-configurable preview lifecycle in the site. The site accepts arbitrary files, classifies ZIP model archives by their directory, preserves preview state, and guards stale texture decodes. Hosts can supply preview jobs without coupling the SDK to a transport or renderer service.

## 0.1.0-alpha.1

### Minor Changes

- 955e863: Publish `@pixi-board/capabilities` and `@pixi-board/agent-tools`; remove `@pixi-board/mcp-host`.

  A third-party agent project can now embed the canvas and drive it from its own
  agent layer without taking the renderer: install `@pixi-board/core` +
  `@pixi-board/capabilities` (+ optionally `@pixi-board/agent-tools`) and run
  headless. Both packages externalize their dependencies, so there is exactly one
  `capabilities` implementation on npm.

  `agent-tools` keeps its `./schemas` subpath so the `canvas.read` / `canvas.write`
  JSON Schemas can be registered directly with an agent framework's tool registry.

  `mcp-host` is deleted. It only implemented `tools/call` — no `initialize` or
  `tools/list` handshake — so it could not be attached to a real MCP client, and it
  was never published. Transport (MCP, HTTP, in-process) is now explicitly the
  integrator's concern; the SDK ships the tool contract and its schemas.

  `CapabilityError` now carries a `brand` field, and `isCapabilityError()` is
  exported. `pixiboardjs` inlines capabilities into its bundle, so an error thrown
  by a board is not an `instanceof` the class a separately installed consumer
  imports; the brand makes that identification work across copies. Error mapping in
  `capabilities` and `agent-tools` uses it, which also fixes the pre-existing case
  where such an error was flattened to `INTERNAL_ERROR`.

### Patch Changes

- 9415656: Prepare reproducible JavaScript and declaration artifacts, formal package exports, API reporting, and release-size gates for the P6 publishability workflow.

All notable changes to `@pixi-board/plugin-sdk` will be documented here.
