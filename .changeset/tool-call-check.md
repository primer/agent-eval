---
'@primer/agent-eval': minor
---

Add `createToolCallCheck` to verify whether a tool call was requested during a
session.

Custom check hooks receive session `messages` for event-based criteria, with
`isMessageType` exported to narrow known event payloads.
