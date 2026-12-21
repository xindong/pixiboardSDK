---
"pixiboardjs": patch
---

Connection drags treat the empty interior of a container that cannot accept the connection as empty canvas: the preview no longer shows the error state there, and releasing calls `onDropOnEmpty` with the new optional `containerId`, so hosts can create the next node inside that container. Containers that accept the connection remain normal targets.
