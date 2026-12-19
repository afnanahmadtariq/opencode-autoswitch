import { watchGoals } from "./goal.js"

const openai = { providerID: "openai" }
const retryDelay = 1_000

// The active credential is server-wide, so share the queue across plugin setups.
let switchQueue = Promise.resolve()
/** @type {Map<string, number>} */
const exhaustedUntil = new Map()
const defaultCooldown = 60 * 60 * 1_000

/** @param {unknown} value */
function configuredAccounts(value) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length < 2) {
    throw new Error("opencode-autoswitch: configure at least two saved OpenAI account labels or IDs in options.accounts")
  }
  const accounts = value.map((account) => {
    if (typeof account !== "string" || !account.trim()) {
      throw new Error("opencode-autoswitch: each account label or ID must be a non-empty string")
    }
    return account.trim()
  })
  if (new Set(accounts.map((account) => account.toLowerCase())).size !== accounts.length) {
    throw new Error("opencode-autoswitch: options.accounts must not contain duplicates")
  }
  return accounts
}

/** @type {import("@opencode/plugin").Plugin.Plugin} */
const plugin = {
  id: "opencode-autoswitch",
  async setup(ctx) {
    const accounts = configuredAccounts(ctx.options.accounts)
    const goals = watchGoals(ctx)
    /** @type {Map<string, string>} */
    const attemptedAccounts = new Map()

    await ctx.session.hook("experimental.model.resolve", async ({ sessionID, kind }) => {
      if (kind !== "primary") return
      goals.clear(sessionID)
      attemptedAccounts.delete(sessionID)
      try {
        const active = await ctx.integration.connection.active("openai")
        if (active?.type === "credential" && active.method === "oauth") {
          attemptedAccounts.set(sessionID, active.id)
        }
      } catch {
        // Leave normal model resolution alone if the active account cannot be read.
      }
    }, openai)

    await ctx.session.hook("experimental.idle", ({ sessionID }) => {
      attemptedAccounts.delete(sessionID)
    })

    await ctx.session.hook("retry", async (event) => {
      const failedAccount = attemptedAccounts.get(event.sessionID)
      if (failedAccount === undefined || event.error.type !== "provider.chatgpt-limit") return

      const switchAccount = switchQueue.then(async () => {
        event.decision = { retry: false }
        const { data: integration } = await ctx.integration.get({ integrationID: "openai" })
        const saved = integration.connections.filter((account) => account.type === "credential")
        const ordered = accounts?.map((name) => {
          const exact = saved.find((account) => account.id === name)
          if (exact) return exact
          const matches = saved.filter((account) => account.label.toLowerCase() === name.toLowerCase())
          return matches.length === 1 ? matches[0] : undefined
        })
        if (ordered && (ordered.some((account) => account?.method !== "oauth") ||
            new Set(ordered.map((account) => account?.id)).size !== ordered.length)) {
          console.warn("opencode-autoswitch: each configured entry must resolve to a different saved OpenAI OAuth account")
          return
        }

        const active = await ctx.integration.connection.active("openai")
        if (active?.type !== "credential" || active.method !== "oauth") return
        let next
        if (ordered) {
          const failedIndex = ordered.findIndex((account) => account?.id === failedAccount)
          const activeIndex = ordered.findIndex((account) => account?.id === active.id)
          if (failedIndex === -1 || activeIndex < failedIndex) return
          next = ordered[activeIndex === failedIndex ? activeIndex + 1 : activeIndex]
        } else {
          const now = Date.now()
          const reportedDelay = event.error.retryAfterMs
          exhaustedUntil.set(failedAccount, now + (reportedDelay && reportedDelay > 0 ? reportedDelay : defaultCooldown))
          for (const [id, until] of exhaustedUntil) {
            if (until <= now) exhaustedUntil.delete(id)
          }
          const detected = saved
            .filter((account) => account.method === "oauth")
            .sort((a, b) => a.id.localeCompare(b.id))
          const failedIndex = detected.findIndex((account) => account.id === failedAccount)
          const cycle = [...detected.slice(failedIndex + 1), ...detected.slice(0, failedIndex + 1)]
          const eligible = cycle.filter((account) => account.status?.status !== "needs_auth" &&
            !exhaustedUntil.has(account.id))
          // Reuse the backup if another session already handled this failure.
          next = eligible.find((account) => account.id === active.id) ?? eligible[0]
        }

        if (!next || next.status?.status === "needs_auth") return
        if (active.id !== next.id) {
          await ctx.credential.activate({ credentialID: next.id })
          const activated = await ctx.integration.connection.active("openai")
          if (activated?.type !== "credential" || activated.id !== next.id) return
        }
        event.decision = { retry: true, delay: retryDelay }
        await goals.arm(event.sessionID, event.error.message)
      })
      switchQueue = switchAccount.catch(() => {
        console.warn("opencode-autoswitch: account fallback failed; check the saved accounts in /connect")
      })
      await switchQueue
    }, openai)
    return goals.dispose
  },
}

export default plugin
