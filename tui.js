// Jev badge for the OpenCode TUI.
//
// The TUI draws an MCP tool call as one muted line and keeps its output folded
// away as plain text, and a TUI plugin has no hook to restyle that line. So the
// visible signal lives here instead: a pink "JEV" badge in the prompt footer
// that carries the question and the last answer, one toast that names the
// question when a call lands, and a `/jev` dialog that lists every decision in
// the session. Charts drawn in the transcript come from the ```chart fence
// renderer, not from this file.
//
// Two call paths reach this file. A direct `ask_jev` tool part is tracked from
// input start to success. A Code Mode `execute` part is checked on success,
// because its metadata lists the nested tools it ran and its output carries the
// value the script returned.
//
// Badge and toast state is kept per root session because the shared server
// sends every session's events to every TUI; keying by root session keeps
// subagent calls with their parent while hiding unrelated sessions.
//
// The parsing, the bands and the labels live in ./logic.js, which has no
// renderer and runs under `node --test`.

import { appendFileSync } from "node:fs"
import { BoxRenderable, RGBA, ScrollBoxRenderable, TextRenderable } from "@opentui/core"
import {
  JEV_TOOL,
  clampText,
  decisionsFrom,
  jevCallsOf,
  questionsOf,
  repliesOf,
  rootOf,
  shortLabel,
  textOf,
  verdictsOf,
  worstBand,
} from "./logic.js"

const LOG = "/tmp/opencode-jev-badge.log"
const PINK = RGBA.fromHex("#ff79c6")
/** A batch of calls shows one toast, not one per call. */
const COALESCE_MS = 1200
const TOAST_MS = 6000
const ROUTE_POLL_MS = 500
const TOAST_QUESTION = 48
const BAR_CELLS = 8

function debug(line) {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // A log that cannot be written must never break the TUI.
  }
}

export default {
  id: "opencode.jev",
  setup(context) {
    /** Tool part id → the call this plugin knows about. */
    const calls = new Map()
    /** Root session id → last badge state for that session tree. */
    const badges = new Map()
    /** Root session ids already checked against message history. */
    const hydrated = new Set()
    /** Root session id → coalesced toast batch and its flush timer. */
    const pending = new Map()
    let lastRoot
    let unregisterSlot
    let dialogOpen = false

    const brand = new TextRenderable(context.renderer, {
      content: "● JEV",
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
      fg: PINK,
    })
    const value = new TextRenderable(context.renderer, {
      content: "",
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
      fg: context.theme.text.muted,
    })
    const badge = new BoxRenderable(context.renderer, {
      flexDirection: "row",
      gap: 1,
      flexShrink: 0,
    })
    badge.add(brand)
    badge.add(value)

    function rootSession(id) {
      return rootOf((x) => context.data.session.get(x), id)
    }

    function currentRoot() {
      const r = context.ui.router.current()
      return r?.type === "session" ? rootSession(r.sessionID) : undefined
    }

    // Registering at setup would leave a blank row in the footer before the
    // first decision; the badge appears only once it has something to say.
    function showBadge() {
      if (unregisterSlot) return
      unregisterSlot = context.ui.slot({
        append: "prompt.footer.status",
        render: () => badge,
      })
      debug("slot registered")
    }

    function render() {
      const root = currentRoot()
      const state = root ? badges.get(root) : undefined
      if (state) {
        showBadge()
        value.content = state.text
        value.fg = state.color
        return
      }
      value.content = ""
      if (unregisterSlot) {
        unregisterSlot()
        unregisterSlot = undefined
      }
    }

    function setBadge(sessionID, text, color) {
      const root = rootSession(sessionID)
      if (!root) return
      badges.set(root, { text, color })
      render()
    }

    function colorOf(band) {
      const feedback = context.theme.text.feedback
      if (band === "REJECT") return feedback.error.base
      if (band === "UNSURE") return feedback.warning.base
      return feedback.success.base
    }

    function badgeFor(verdicts) {
      const first = verdicts[0]
      const more = verdicts.length > 1 ? ` +${verdicts.length - 1}` : ""
      const label = shortLabel(first.question ?? first.id, 22)
      // The answer word matters as much as the number: "normal 0.97" says more
      // than "0.97" when the question was a choice.
      return {
        text: `${label} ${first.answer}${more}`,
        color: colorOf(worstBand(verdicts)),
      }
    }

    // Route changes do not emit a data event, so poll to swap the footer badge
    // when the user switches sessions and hydrate old sessions once from history.
    function syncRoute() {
      const root = currentRoot()
      const waiting = root && !badges.has(root) && !hydrated.has(root)
      if (root === lastRoot && !waiting) return
      lastRoot = root
      if (root && !badges.has(root) && !hydrated.has(root)) {
        const route = context.ui.router.current()
        const messages = route?.type === "session" ? context.data.session.message.list(route.sessionID) : undefined
        // History may not be loaded yet on the first tick: retry on the next
        // tick instead of marking this session as empty forever.
        if (messages) {
          hydrated.add(root)
          const decisions = decisionsFrom(messages)
          const newest = decisions[0]
          if (newest?.verdicts?.length) {
            badges.set(root, badgeFor(newest.verdicts))
          }
        }
      }
      render()
    }

    function flushToast(root) {
      const entry = pending.get(root)
      if (!entry) return
      pending.delete(root)
      const { sessionID, verdicts, calls: callCount } = entry

      const targetRoot = rootSession(sessionID)
      if (!targetRoot || targetRoot !== currentRoot()) {
        debug(`toast dropped session=${targetRoot ?? root}`)
        return
      }

      const shown = verdicts.slice(0, 2)
      const more = verdicts.length > shown.length ? ` +${verdicts.length - shown.length}` : ""
      const extraCalls = callCount > 1 ? ` · ${callCount} calls` : ""
      const message = shown.length
        ? shown
            .map((verdict) => {
              const asked = verdict.question ? clampText(verdict.question, TOAST_QUESTION) : verdict.id
              return `${asked} → ${verdict.answer} ${verdict.band}`
            })
            .join(" · ") + more + extraCalls
        : "Returned no typed answers"

      const band = verdicts.length ? worstBand(verdicts) : "UNSURE"
      const variant = band === "ACT" ? "success" : band === "UNSURE" ? "warning" : "error"
      debug(`toast ${variant} session=${targetRoot}: ${message}`)
      context.ui.toast.show({
        title: "Jev",
        message,
        variant,
        duration: TOAST_MS,
        sessionID,
      })
    }

    function queueToast(sessionID, verdicts) {
      const root = rootSession(sessionID)
      if (!root) return
      const existing = pending.get(root)
      if (existing?.timer) clearTimeout(existing.timer)
      const callCount = (existing?.calls ?? 0) + 1
      const timer = setTimeout(() => flushToast(root), COALESCE_MS)
      timer.unref?.()
      pending.set(root, { sessionID, verdicts, calls: callCount, timer })
    }

    function fail(sessionID, message) {
      const root = rootSession(sessionID)
      setBadge(sessionID, "!", context.theme.text.feedback.error.base)
      debug(`failed: ${message}`)
      if (!root || root !== currentRoot()) return
      context.ui.toast.show({
        title: "Jev",
        message: message.replace(/\s+/g, " ").slice(0, 120),
        variant: "error",
        duration: TOAST_MS,
        sessionID,
      })
    }

    /** One completed call, direct or nested: badge now, one toast per batch. */
    function report(sessionID, raw, input) {
      const questions = questionsOf(input)
      const verdicts = repliesOf(raw)
        .flatMap(verdictsOf)
        .map((verdict) => ({ ...verdict, question: questions[verdict.id] }))

      if (verdicts.length === 0) {
        // The call ran but the script did not return the answer: mark it, do
        // not invent a number.
        setBadge(sessionID, "", PINK)
        return
      }

      const { text, color } = badgeFor(verdicts)
      setBadge(sessionID, text, color)
      debug(
        `verdict session=${rootSession(sessionID)} ${verdicts.map((verdict) => `${verdict.id}=${verdict.answer} ${verdict.band}`).join(" | ")}`,
      )
      queueToast(sessionID, verdicts)
    }

    // ---- the /jev dialog ------------------------------------------------

    /**
     * A single-line text node. Long text is cut by the layout, not by a guessed
     * character count, so a narrow dialog truncates at its own edge.
     */
    function line(content, fg, options = {}) {
      return new TextRenderable(context.renderer, {
        content,
        height: 1,
        wrapMode: "none",
        truncate: true,
        flexShrink: 1,
        fg,
        ...options,
      })
    }

    /** `flexGrow` text that yields to the row width instead of pushing past it. */
    function flexible(content, fg) {
      return line(content, fg, { flexGrow: 1, flexShrink: 1, minWidth: 0 })
    }

    function clockOf(at) {
      const date = new Date(at)
      return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
    }

    /** A thin meter: a heavy run for the value, a light run for the rest. */
    function meter(container, size, color, muted) {
      const filled = Math.max(0, Math.min(BAR_CELLS, Math.round(size * BAR_CELLS)))
      container.add(line("━".repeat(filled), color, { flexShrink: 0 }))
      if (filled < BAR_CELLS) {
        container.add(line("─".repeat(BAR_CELLS - filled), muted, { flexShrink: 0 }))
      }
    }

    function decisionRow(decision) {
      const theme = context.theme
      const row = new BoxRenderable(context.renderer, {
        flexDirection: "column",
        flexShrink: 0,
        width: "100%",
        marginTop: 1,
      })

      const first = decision.verdicts[0]
      const head = new BoxRenderable(context.renderer, { flexDirection: "row", gap: 1, width: "100%" })
      head.add(line(clockOf(decision.at), theme.text.muted, { flexShrink: 0 }))
      head.add(flexible(first.question ?? first.id, theme.text.base))
      row.add(head)

      if (decision.state) {
        row.add(line(`state: ${decision.state}`, theme.text.muted, { width: "100%", flexShrink: 0 }))
      }

      for (const verdict of decision.verdicts) {
        const color = colorOf(verdict.band)
        const answer = new BoxRenderable(context.renderer, { flexDirection: "row", gap: 1, width: "100%" })
        answer.add(line(shortLabel(verdict.id, 16), theme.text.base, { flexShrink: 0 }))
        answer.add(line(verdict.answer, color, { flexShrink: 0 }))
        meter(answer, verdict.value, color, theme.text.muted)
        answer.add(line(verdict.band, color, { flexShrink: 0 }))
        row.add(answer)
      }

      return row
    }

    function historyView(decisions) {
      const theme = context.theme
      const count = decisions.length
      // The dialog box is content-sized, so nothing here may grow: a growing
      // scrollbox would stretch the popup to the full terminal height.
      const shell = new BoxRenderable(context.renderer, {
        flexDirection: "column",
        width: "100%",
        border: true,
        borderStyle: "rounded",
        borderColor: theme.text.muted,
        title: " Jev decisions ",
        titleColor: theme.text.base,
        bottomTitle: " esc close ",
        bottomTitleColor: theme.text.muted,
        bottomTitleAlignment: "right",
        paddingLeft: 1,
        paddingRight: 1,
        paddingTop: 1,
        paddingBottom: 1,
      })

      shell.add(
        line(
          count === 0
            ? "No decisions in this session yet"
            : `${count} decision${count === 1 ? "" : "s"} · newest first · /jev refreshes`,
          theme.text.muted,
          { flexShrink: 0 },
        ),
      )

      const rows = context.renderer.height ?? context.renderer.terminalHeight ?? 40
      const maxHeight = Math.max(8, Math.floor(rows * 0.6))
      const scroll = new ScrollBoxRenderable(context.renderer, {
        width: "100%",
        maxHeight,
        scrollY: true,
      })
      for (const decision of decisions) scroll.add(decisionRow(decision))
      shell.add(scroll)
      return shell
    }

    function closeDialog() {
      dialogOpen = false
      context.ui.dialog.clear()
    }

    function openHistory() {
      const route = context.ui.router.current()
      if (route?.type !== "session") {
        context.ui.toast.show({ message: "Open /jev inside a session", variant: "warning" })
        return
      }

      const decisions = decisionsFrom(context.data.session.message.list(route.sessionID) ?? [])
      dialogOpen = true
      debug(`dialog open with ${decisions.length} decisions`)
      context.ui.dialog.set({ size: "large", centered: true })
      context.ui.dialog.show(
        () => historyView(decisions),
        () => {
          dialogOpen = false
          debug("dialog closed")
        },
      )
    }

    // The dialog host does not always close a custom dialog on escape, so this
    // binding owns the key while our dialog is up. It is disabled otherwise.
    // It sits in both the global and the modal layer because a dialog may push
    // its own keymap mode, and one of the two will be the live one.
    const closeCommand = (id) => ({
      id,
      title: "Close Jev decisions",
      bind: "escape",
      palette: false,
      enabled: () => dialogOpen,
      run: () => {
        closeDialog()
        return true
      },
    })

    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: [
        closeCommand("opencode.jev.close"),
        {
          id: "opencode.jev.history",
          title: "Jev decisions",
          group: "Jev",
          palette: true,
          slash: { name: "jev" },
          run: () => openHistory(),
        },
      ],
    }))

    context.keymap.layer(() => ({
      mode: "modal",
      priority: 100,
      commands: [closeCommand("opencode.jev.close.modal")],
    }))

    // ---- live events ----------------------------------------------------

    const stopStart = context.data.on("session.tool.input.started", (event) => {
      const name = event?.data?.name ?? ""
      if (!JEV_TOOL.test(name)) return
      calls.set(event.data.id, { sessionID: event.data.sessionID })
      debug(`start ${event.data.id} (${name}) session=${event.data.sessionID}`)
      setBadge(event.data.sessionID, "…", PINK)
    })

    // The parsed argument arrives with `called`, not with `input.started`.
    const stopCalled = context.data.on("session.tool.called", (event) => {
      const call = calls.get(event.data.id)
      if (call) call.input = event.data.input
    })

    const stopSuccess = context.data.on("session.tool.success", (event) => {
      const sessionID = event.data.sessionID
      const direct = calls.get(event.data.id)
      if (direct) calls.delete(event.data.id)

      // A direct call is known from its start event. Otherwise this part may be
      // a Code Mode script that ran Jev among other tools.
      const nested = direct ? [] : jevCallsOf(event.data.metadata)
      if (!direct && nested.length === 0) return
      if (!direct && !nested.some((call) => call.status === "completed")) {
        debug(`nested jev call did not complete: ${JSON.stringify(nested)}`)
        fail(sessionID, "Jev call failed inside execute")
        return
      }

      const input = direct?.input ?? {
        questions: Object.assign({}, ...nested.map((call) => call.input?.questions ?? {})),
      }
      debug(`success ${event.data.id} nested=${nested.length}`)
      report(sessionID, textOf(event.data.content), input)
    })

    const stopFailure = context.data.on("session.tool.failed", (event) => {
      const call = calls.get(event.data.id)
      if (!call) return
      calls.delete(event.data.id)
      const message = String(event.data?.error?.message ?? "call failed")
      debug(`failed ${event.data.id}: ${message}`)
      fail(call.sessionID, message)
    })

    const routeTimer = setInterval(syncRoute, ROUTE_POLL_MS)
    routeTimer.unref?.()

    debug("setup")

    return () => {
      stopStart()
      stopCalled()
      stopSuccess()
      stopFailure()
      clearInterval(routeTimer)
      for (const entry of pending.values()) clearTimeout(entry.timer)
      pending.clear()
      unregisterSlot?.()
      badge.destroy?.()
      debug("cleanup")
    }
  },
}
