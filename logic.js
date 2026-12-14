// The pure half of the Jev badge: turn an MCP reply and its input into verdicts
// that say what was asked. No renderer, no events, so it runs under `node --test`.
//
// The answer shapes are the typed ones from Jev: noul is P(yes), choice is one
// key plus confidence, score is a position on the ordered criteria plus
// confidence. Bands follow ~/.agents/skills/jev/SKILL.md: 0.80 acts, 0.20
// rejects, and the middle is unsure.

export const JEV_TOOL = /(?:^|[._])ask_jev$/i

const number = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const bandOf = (value, act, reject) =>
  value >= act ? "ACT" : reject !== undefined && value <= reject ? "REJECT" : "UNSURE"

/** The text blocks of a tool result; an MCP reply is one text block. */
export function textOf(content) {
  return (content ?? [])
    .flatMap((part) => (part?.type === "text" ? [part.text] : []))
    .join("\n")
    .trim()
}

/** One verdict per typed answer, each carrying a short answer word and its band. */
export function verdictsOf(reply) {
  const answers = reply?.answers
  if (!answers || typeof answers !== "object") return []

  return Object.entries(answers).flatMap(([id, answer]) => {
    if (!answer || typeof answer !== "object") return []

    if (answer.type === "noul") {
      const value = number(answer.noul)
      if (value === undefined) return []
      const word = value >= 0.5 ? "yes" : "no"
      return [{ id, answer: `${word} ${value.toFixed(2)}`, band: bandOf(value, 0.8, 0.2), value }]
    }

    if (answer.type === "choice") {
      const value = number(answer.confidence)
      if (value === undefined) return []
      return [{ id, answer: `${answer.choice} ${value.toFixed(2)}`, band: bandOf(value, 0.8), value }]
    }

    if (answer.type === "score") {
      const value = number(answer.confidence)
      if (value === undefined) return []
      const lean = number(answer.score)
      return [
        {
          id,
          answer: `${lean === undefined ? answer.score : lean.toFixed(2)} ${value.toFixed(2)}`,
          band: bandOf(value, 0.8),
          value,
        },
      ]
    }

    return []
  })
}

/** A Code Mode script can return one reply, a list of replies, or neither. */
export function repliesOf(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list.filter((item) => item && typeof item === "object" && item.answers)
}

/** The nested tool calls an `execute` part reports, filtered to Jev. */
export function jevCallsOf(metadata) {
  const calls = metadata?.toolCalls
  if (!Array.isArray(calls)) return []
  return calls.filter((call) => typeof call?.tool === "string" && JEV_TOOL.test(call.tool))
}

/**
 * The question each answer belongs to, from the `questions` argument Jev was
 * given. This is what makes the badge readable: an id alone says nothing when
 * the caller names questions `q1` and `q2`.
 */
export function questionsOf(input) {
  const questions = input?.questions
  if (!questions || typeof questions !== "object") return {}
  return Object.fromEntries(
    Object.entries(questions).flatMap(([id, question]) =>
      typeof question?.instructions === "string" ? [[id, question.instructions]] : [],
    ),
  )
}

/** The loudest band wins, so one unsure answer is not hidden by confident ones. */
export function worstBand(verdicts) {
  if (verdicts.some((verdict) => verdict.band === "REJECT")) return "REJECT"
  if (verdicts.some((verdict) => verdict.band === "UNSURE")) return "UNSURE"
  return "ACT"
}

/** A label that fits the footer: no underscores, no more than `max` cells. */
export function shortLabel(text, max = 14) {
  const clean = String(text ?? "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

/** A question long enough for a toast, cut at a word, never mid-word. */
export function clampText(text, max = 64) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * Every decision already recorded in a session, newest first.
 *
 * The panel rebuilds from message history rather than from what this plugin
 * saw live, so it also covers calls made before the plugin loaded, and the
 * calls of any other harness pointed at this server.
 */
export function decisionsFrom(messages) {
  const decisions = []

  for (const message of messages ?? []) {
    for (const part of message?.content ?? []) {
      if (part?.type !== "tool" || part.state?.status !== "completed") continue

      const raw = textOf(part.state.content ?? [])
      if (!raw) continue

      let input
      if (part.name === "execute") {
        const nested = jevCallsOf(part.state.metadata)
        if (nested.length === 0) continue
        input = { questions: Object.assign({}, ...nested.map((call) => call.input?.questions ?? {})) }
      } else if (typeof part.name === "string" && JEV_TOOL.test(part.name)) {
        input = typeof part.state.input === "object" ? part.state.input : {}
      } else {
        continue
      }

      const questions = questionsOf(input)
      const verdicts = repliesOf(raw)
        .flatMap(verdictsOf)
        .map((verdict) => ({ ...verdict, question: questions[verdict.id] }))
      if (verdicts.length === 0) continue

      decisions.push({
        at: part.time?.created ?? message.time?.created ?? 0,
        state: typeof input?.state === "string" ? input.state : "",
        verdicts,
      })
    }
  }

  return decisions.sort((left, right) => right.at - left.at)
}

/**
 * Walk `parentID` up to the root session so subagent calls stay attributed to
 * the user's visible session. Stops on unknown sessions (returning the last
 * known id) and on cycles.
 */
export function rootOf(get, id) {
  if (typeof id !== "string") return undefined
  const seen = new Set()
  let current = id
  while (typeof current === "string" && !seen.has(current)) {
    seen.add(current)
    const parent = get?.(current)?.parentID
    if (typeof parent !== "string" || !parent) return current
    current = parent
  }
  return current
}
