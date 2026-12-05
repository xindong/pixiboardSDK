---
"pixiboardjs": minor
---

Extend `BoardCoreOptions.idFactory` to accept optional `BoardIdContext` (`{ kind: "node"; nodeType } | { kind: "connection"; source; target } | { kind: "transaction" }`) in a backwards-compatible way, expose `BoardCore.nextId(context?)` and `BoardCapabilities.createId(context?)`, and route `agent-tools` `ref` node creation through `capabilities.createId` instead of hardcoded `crypto.randomUUID()`.
