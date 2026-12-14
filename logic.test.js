import assert from "node:assert/strict"
import test from "node:test"
import {
  clampText,
  decisionsFrom,
  jevCallsOf,
  questionsOf,
  repliesOf,
  shortLabel,
  textOf,
  verdictsOf,
  worstBand,
} from "./logic.js"

const reply = (answers) => ({ model: "jev-1.13", answers })

test("noul reads as the probability of yes, with the skill's bands", () => {
  assert.deepEqual(verdictsOf(reply({ ship: { type: "noul", noul: 0.82 } })), [
    { id: "ship", answer: "yes 0.82", band: "ACT", value: 0.82 },
  ])
  assert.equal(verdictsOf(reply({ x: { type: "noul", noul: 0.12 } }))[0].band, "REJECT")
  assert.equal(verdictsOf(reply({ x: { type: "noul", noul: 0.12 } }))[0].answer, "no 0.12")
  assert.equal(verdictsOf(reply({ x: { type: "noul", noul: 0.5 } }))[0].band, "UNSURE")
})

test("choice and score read from confidence", () => {
  assert.equal(
    verdictsOf(reply({ route: { type: "choice", choice: "critical", confidence: 0.91, probabilities: {} } }))[0]
      .answer,
    "critical 0.91",
  )
  assert.equal(
    verdictsOf(reply({ route: { type: "choice", choice: "lite", confidence: 0.55, probabilities: {} } }))[0].band,
    "UNSURE",
  )
  assert.equal(
    verdictsOf(reply({ mood: { type: "score", score: 1.38, confidence: 0.84, legend: {} } }))[0].answer,
    "1.38 0.84",
  )
})

test("an unknown or broken answer is dropped, not guessed", () => {
  assert.deepEqual(verdictsOf(reply({ x: { type: "noul", noul: "nope" } })), [])
  assert.deepEqual(verdictsOf(reply({ x: { type: "mystery", value: 3 } })), [])
  assert.deepEqual(verdictsOf({}), [])
  assert.deepEqual(verdictsOf(undefined), [])
})

test("a reply is found in a bare object, a list, or nowhere", () => {
  assert.equal(repliesOf(JSON.stringify(reply({ a: { type: "noul", noul: 0.9 } }))).length, 1)
  assert.equal(
    repliesOf(JSON.stringify([reply({ a: { type: "noul", noul: 0.9 } }), { other: 1 }])).length,
    1,
  )
  assert.deepEqual(repliesOf("not json"), [])
})

test("nested jev calls are recognised by tool name", () => {
  const metadata = {
    toolCalls: [
      { tool: "jev.ask_jev", status: "completed" },
      { tool: "search", status: "completed" },
      { tool: "ask_jev", status: "running" },
      { tool: "jev.ask_jev_extra", status: "completed" },
    ],
  }
  assert.deepEqual(
    jevCallsOf(metadata).map((call) => call.tool),
    ["jev.ask_jev", "ask_jev"],
  )
  assert.deepEqual(jevCallsOf(undefined), [])
  assert.deepEqual(jevCallsOf({ toolCalls: "no" }), [])
})

test("the question text comes from the call's questions argument", () => {
  const input = {
    state: "evidence",
    questions: {
      ship: { type: "noul", instructions: "Should the release ship today?" },
      route: { type: "choice", instructions: "Which lane does this take?", criteria: {} },
      broken: { type: "noul" },
    },
  }
  assert.deepEqual(questionsOf(input), {
    ship: "Should the release ship today?",
    route: "Which lane does this take?",
  })
  assert.deepEqual(questionsOf(undefined), {})
  assert.deepEqual(questionsOf({ questions: "no" }), {})
})

test("footer labels are short and readable", () => {
  assert.equal(shortLabel("Should the release ship today?"), "Should the re…")
  assert.equal(shortLabel("blocks_ship"), "blocks ship")
  assert.equal(shortLabel("ship"), "ship")
  assert.equal(shortLabel(undefined), "")
})

test("toast questions cut at a word, never mid-word", () => {
  assert.equal(clampText("short question"), "short question")
  assert.equal(clampText("a".repeat(80), 10), "aaaaaaaaa…")
  assert.equal(clampText("which lane does this release take today", 20), "which lane does…")
})

test("one unsure answer is not hidden by confident ones", () => {
  assert.equal(worstBand([{ band: "ACT" }, { band: "UNSURE" }]), "UNSURE")
  assert.equal(worstBand([{ band: "ACT" }, { band: "REJECT" }]), "REJECT")
  assert.equal(worstBand([{ band: "ACT" }]), "ACT")
})

test("history rebuilds every decision in the session, newest first", () => {
  const direct = {
    type: "tool",
    name: "ask_jev",
    time: { created: 1000 },
    state: {
      status: "completed",
      input: { state: "evidence", questions: { ship: { type: "noul", instructions: "Ship today?" } } },
      content: [{ type: "text", text: JSON.stringify(reply({ ship: { type: "noul", noul: 0.82 } })) }],
    },
  }
  const nested = {
    type: "tool",
    name: "execute",
    time: { created: 2000 },
    state: {
      status: "completed",
      metadata: {
        toolCalls: [
          { tool: "jev.ask_jev", status: "completed", input: { questions: { route: { instructions: "Which lane?" } } } },
          { tool: "search", status: "completed" },
        ],
      },
      content: [{ type: "text", text: JSON.stringify(reply({ route: { type: "choice", choice: "normal", confidence: 0.9 } })) }],
    },
  }
  const ignored = { type: "tool", name: "shell", state: { status: "completed", content: [{ type: "text", text: "{}" }] } }
  const running = { ...direct, state: { ...direct.state, status: "running" } }

  const decisions = decisionsFrom([
    { content: [direct, ignored, running] },
    { content: [nested] },
  ])

  assert.equal(decisions.length, 2)
  assert.equal(decisions[0].at, 2000)
  assert.equal(decisions[0].verdicts[0].question, "Which lane?")
  assert.equal(decisions[1].verdicts[0].question, "Ship today?")
})

test("text blocks are joined, other content is ignored", () => {
  assert.equal(
    textOf([
      { type: "text", text: "one" },
      { type: "file", uri: "file:///x" },
      { type: "text", text: "two" },
    ]),
    "one\ntwo",
  )
  assert.equal(textOf(undefined), "")
})

test("rootOf walks subagents up to their root session and stops on cycles", async () => {
  const { rootOf } = await import("./logic.js")
  const sessions = {
    root: { id: "root" },
    child: { id: "child", parentID: "root" },
    grandchild: { id: "grandchild", parentID: "child" },
    loopA: { id: "loopA", parentID: "loopB" },
    loopB: { id: "loopB", parentID: "loopA" },
  }
  const get = (id) => sessions[id]
  assert.equal(rootOf(get, "root"), "root")
  assert.equal(rootOf(get, "grandchild"), "root")
  assert.equal(rootOf(get, "unknown"), "unknown")
  assert.equal(rootOf(get, undefined), undefined)
  assert.ok(["loopA", "loopB"].includes(rootOf(get, "loopA")))
})
