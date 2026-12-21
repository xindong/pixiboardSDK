# Changelog

## 0.1.0-alpha.15

### Patch Changes

- @pixi-board/core@0.1.0-alpha.15
- @pixi-board/capabilities@0.1.0-alpha.15

## 0.1.0-alpha.14

### Patch Changes

- @pixi-board/core@0.1.0-alpha.14
- @pixi-board/capabilities@0.1.0-alpha.14

## 0.1.0-alpha.13

### Patch Changes

- @pixi-board/core@0.1.0-alpha.13
- @pixi-board/capabilities@0.1.0-alpha.13

## 0.1.0-alpha.12

### Patch Changes

- @pixi-board/core@0.1.0-alpha.12
- @pixi-board/capabilities@0.1.0-alpha.12

## 0.1.0-alpha.11

### Patch Changes

- @pixi-board/core@0.1.0-alpha.11
- @pixi-board/capabilities@0.1.0-alpha.11

## 0.1.0-alpha.10

### Patch Changes

- @pixi-board/core@0.1.0-alpha.10
- @pixi-board/capabilities@0.1.0-alpha.10

## 0.1.0-alpha.9

### Patch Changes

- @pixi-board/core@0.1.0-alpha.9
- @pixi-board/capabilities@0.1.0-alpha.9

## 0.1.0-alpha.8

### Patch Changes

- @pixi-board/core@0.1.0-alpha.8
- @pixi-board/capabilities@0.1.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- Updated dependencies [b9344de]
  - @pixi-board/core@0.1.0-alpha.7
  - @pixi-board/capabilities@0.1.0-alpha.7

## 0.1.0-alpha.6

### Patch Changes

- Preserve original media resources, fit imported content to its natural dimensions, and provide Node media preparation for reliable image, video, and audio previews. Support non-history media updates and safer asset import contracts.
- Updated dependencies
  - @pixi-board/core@0.1.0-alpha.6
  - @pixi-board/capabilities@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- Updated dependencies
  - @pixi-board/core@0.1.0-alpha.5
  - @pixi-board/capabilities@0.1.0-alpha.5

## 0.1.0-alpha.4

### Patch Changes

- @pixi-board/core@0.1.0-alpha.4
- @pixi-board/capabilities@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

- @pixi-board/core@0.1.0-alpha.3
- @pixi-board/capabilities@0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- Add validated content-addressed preview variants, shared preview state and stable viewport/reset sizing helpers, and a host-configurable preview lifecycle in the site. The site accepts arbitrary files, classifies ZIP model archives by their directory, preserves preview state, and guards stale texture decodes. Hosts can supply preview jobs without coupling the SDK to a transport or renderer service.
- Updated dependencies
  - @pixi-board/core@0.1.0-alpha.2
  - @pixi-board/capabilities@0.1.0-alpha.2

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

- Updated dependencies [9415656]
- Updated dependencies [955e863]
- Updated dependencies [199a6e4]
- Updated dependencies [955e863]
  - @pixi-board/core@0.1.0-alpha.1
  - @pixi-board/capabilities@0.1.0-alpha.1

All notable changes to `@pixi-board/agent-tools` will be documented here.
