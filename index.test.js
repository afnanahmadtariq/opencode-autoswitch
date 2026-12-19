import assert from "node:assert/strict"
import test from "node:test"
import plugin from "./index.js"

const connections = ["primary", "backup", "reserve"].map((label) => ({
  type: "credential",
  method: "oauth",
  id: `cred_${label}`,
  label,
}))

function fixture(saved = connections, activeIndex = 0) {
  const activations = []
  let active = saved[activeIndex]
  return {
    activations,
    auth: {
      integration: {
        get: async () => ({ data: { connections: saved } }),
        connection: { active: async () => active },
      },
      credential: {
        activate: async ({ credentialID }) => {
          activations.push(credentialID)
          active = saved.find((account) => account.id === credentialID)
        },
      },
    },
  }
}

async function load(auth, options = { accounts: ["primary", "backup", "reserve"] }) {
  const hooks = new Map()
  const commands = []
  let goal = null
  let onGoalChanged
  await plugin.setup({
    ...auth,
    options,
    rpc: () => ({
      get: async () => goal,
      events: { on: (_name, callback) => { onGoalChanged = callback } },
    }),
    session: {
      hook: async (name, callback) => hooks.set(name, callback),
      wait: async () => {},
      command: async (command) => commands.push(command),
    },
  })
  return {
    commands,
    async updateGoal(sessionID, next) {
      goal = next
      await onGoalChanged({ data: { sessionID, goal } })
    },
    resolve: (sessionID) => hooks.get("experimental.model.resolve")({ sessionID, kind: "primary" }),
    async retry(sessionID, type = "provider.chatgpt-limit", retryAfterMs) {
      const event = { sessionID, error: { type, message: "Quota exhausted", retryAfterMs }, decision: { retry: true, delay: 5000 } }
      await hooks.get("retry")(event)
      return event.decision
    },
  }
}

test("simultaneous quota failures retry on the same backup, then advance in order without wrapping", async () => {
  const { auth, activations } = fixture()
  const first = await load(auth)
  const second = await load(auth)
  await Promise.all([first.resolve("first"), second.resolve("second")])

  const parallel = await Promise.all([first.retry("first"), second.retry("second")])
  assert.ok(parallel.every((decision) => decision.retry))
  assert.deepEqual(activations, ["cred_backup"])

  await first.resolve("first")
  assert.equal((await first.retry("first")).retry, true)
  assert.deepEqual(activations, ["cred_backup", "cred_reserve"])

  await first.resolve("first")
  assert.deepEqual(await first.retry("first"), { retry: false })
  assert.deepEqual(activations, ["cred_backup", "cred_reserve"])
})

test("normal rate limiting keeps OpenCode's original retry decision", async () => {
  const { auth, activations } = fixture()
  const session = await load(auth)
  await session.resolve("first")

  assert.deepEqual(await session.retry("first", "provider.rate-limit"), { retry: true, delay: 5000 })
  assert.deepEqual(activations, [])
})

test("a missing backup cannot activate a different credential", async () => {
  const { auth, activations } = fixture()
  const session = await load(auth, { accounts: ["primary", "missing"] })
  await session.resolve("first")

  assert.deepEqual(await session.retry("first"), { retry: false })
  assert.deepEqual(activations, [])
})

test("auto detection skips API keys and unavailable accounts and does not retry an exhausted account", async () => {
  const { auth, activations } = fixture([
    ...connections.slice(0, 2),
    { ...connections[2], status: { status: "needs_auth" } },
    { type: "credential", method: "key", id: "cred_key" },
  ])
  const session = await load(auth, {})
  await session.resolve("auto")
  assert.equal((await session.retry("auto")).retry, true)
  await session.resolve("auto")
  assert.deepEqual(await session.retry("auto"), { retry: false })
  assert.deepEqual(activations, ["cred_backup"])
})

test("auto detection walks the list from the active account and wraps to a recovered account", async (t) => {
  const saved = connections.map((account, index) => ({ ...account, id: `cycle_${index + 1}` }))
  const { auth, activations } = fixture(saved, 1)
  const session = await load(auth, {})
  let now = 1000
  t.mock.method(Date, "now", () => now)

  await session.resolve("cycle")
  assert.equal((await session.retry("cycle", "provider.chatgpt-limit", 50)).retry, true)
  await session.resolve("cycle")
  assert.equal((await session.retry("cycle")).retry, true)
  now += 51
  await session.resolve("cycle")
  assert.equal((await session.retry("cycle")).retry, true)
  await session.resolve("cycle")
  assert.deepEqual(await session.retry("cycle"), { retry: false })
  assert.deepEqual(activations, ["cycle_3", "cycle_1", "cycle_2"])
})

test("resumes the same goal once if the quota failure still pauses it after fallback", async () => {
  const { auth } = fixture()
  const session = await load(auth)
  const active = { id: "goal", status: "active", updatedAt: 1 }
  await session.updateGoal("first", active)
  await session.resolve("first")
  await session.retry("first")
  const paused = { ...active, status: "paused", reason: "The session failed: Quota exhausted", updatedAt: 2 }
  await session.updateGoal("first", paused)
  await session.updateGoal("first", paused)
  assert.deepEqual(session.commands, [{ sessionID: "first", name: "goal", text: "resume" }])
})

test("does not resume a manually paused goal", async () => {
  const { auth } = fixture()
  const session = await load(auth)
  const active = { id: "goal", status: "active", updatedAt: 1 }
  await session.updateGoal("first", active)
  await session.resolve("first")
  await session.retry("first")
  await session.updateGoal("first", { ...active, status: "paused", reason: "Paused by the user", updatedAt: 2 })
  assert.deepEqual(session.commands, [])
})
