import assert from "node:assert/strict"
import test from "node:test"
import plugin from "./index.js"

const connections = ["primary", "backup", "reserve"].map((label) => ({
  type: "credential",
  method: "oauth",
  id: `cred_${label}`,
  label,
}))

function fixture() {
  const activations = []
  let active = connections[0]
  return {
    activations,
    auth: {
      integration: {
        get: async () => ({ data: { connections } }),
        connection: { active: async () => active },
      },
      credential: {
        activate: async ({ credentialID }) => {
          activations.push(credentialID)
          active = connections.find((account) => account.id === credentialID)
        },
      },
    },
  }
}

async function load(auth, accounts = ["primary", "backup", "reserve"]) {
  const hooks = new Map()
  await plugin.setup({
    ...auth,
    options: { accounts },
    session: { hook: async (name, callback) => hooks.set(name, callback) },
  })
  return {
    resolve: (sessionID) => hooks.get("experimental.model.resolve")({ sessionID, kind: "primary" }),
    async retry(sessionID, type = "provider.chatgpt-limit") {
      const event = { sessionID, error: { type }, decision: { retry: true, delay: 5000 } }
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
  const session = await load(auth, ["primary", "missing"])
  await session.resolve("first")

  assert.deepEqual(await session.retry("first"), { retry: false })
  assert.deepEqual(activations, [])
})
