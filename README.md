# opencode-jev-badge

The OpenCode TUI plugin that shows Jev decisions: a pink `● JEV` badge in the prompt footer, one toast per batch of calls, and a `/jev` dialog with every decision in the session.

The badge and toasts show only the session you look at, plus its subagents. The server sends every session's tool events to every open TUI, so the plugin keeps state per root session and shows only the current route's state.

```mermaid
flowchart LR
  E[tool event, any session] --> R[rootOf: subagent -> parent]
  R --> M[(state per root session)]
  P[route poll 500 ms] --> C{root = current route?}
  M --> C
  C -->|yes| B[footer badge + toast]
  C -->|no| H[kept, not shown; toast dropped]
```

## Install

Add it to `plugins` in your OpenCode config:

```jsonc
"plugins": ["acastro2/opencode-jev-badge#v0.1.0"]
```

## Files

| File | What |
| --- | --- |
| `index.js` | Server half. Does nothing; OpenCode needs it to load the package. |
| `tui.js` | Badge, toasts, `/jev` dialog, event handlers, route poll. |
| `logic.js` | Pure parsing: verdicts, bands (0.80 act, 0.20 reject), labels, `rootOf`, `decisionsFrom`. No renderer. |
| `logic.test.js` | `node --test` for `logic.js`. |

## Behaviour

- A direct `ask_jev` call is tracked from `session.tool.input.started` to `success`. A Code Mode `execute` call is read on `success` from its `metadata.toolCalls`.
- No router event exists, so `syncRoute` polls `context.ui.router.current()` every 500 ms. On the first visit to a session it fills the badge from `context.data.session.message.list` and retries until that history is loaded.
- A subagent the TUI has not cached yet counts as its own root, so its calls stay hidden until the parent is known.

## Verify

```sh
node --test
node --check tui.js
```

Live: make one Jev call, then read `/tmp/opencode-jev-badge.log`. Each open TUI logs one line. Only the TUI on that session logs `toast success session=<id>`; the others log `toast dropped`.

## Do not

- Do not make the badge global again; every TUI gets every session's events.
- Do not change the plugin id `opencode.jev`, the slot `prompt.footer.status`, or the `/jev` command.
