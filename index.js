const openai = { providerID: "openai" }
const retryDelay = 1_000

// The active credential is server-wide, so share the queue across plugin setups.
let switchQueue = Promise.resolve()

/** @param {unknown} value */
function configuredAccounts(value) {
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
    /** @type {Map<string, string>} */
    const attemptedAccounts = new Map()

    await ctx.session.hook("experimental.model.resolve", async ({ sessionID, kind }) => {
      if (kind !== "primary") return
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
        const ordered = accounts.map((name) => {
          const exact = saved.find((account) => account.id === name)
          if (exact) return exact
          const matches = saved.filter((account) => account.label.toLowerCase() === name.toLowerCase())
          return matches.length === 1 ? matches[0] : undefined
        })
        if (ordered.some((account) => account?.method !== "oauth") ||
            new Set(ordered.map((account) => account?.id)).size !== ordered.length) {
          console.warn("opencode-autoswitch: each configured entry must resolve to a different saved OpenAI OAuth account")
          return
        }

        const active = await ctx.integration.connection.active("openai")
        if (active?.type !== "credential" || active.method !== "oauth") return
        const failedIndex = ordered.findIndex((account) => account?.id === failedAccount)
        const activeIndex = ordered.findIndex((account) => account?.id === active.id)
        if (failedIndex === -1 || activeIndex < failedIndex) return

        if (activeIndex > failedIndex) {
          // A concurrent session already advanced the account. Retry without skipping it.
          event.decision = { retry: true, delay: retryDelay }
          return
        }

        const next = ordered[activeIndex + 1]
        if (!next || next.status?.status === "needs_auth") return
        await ctx.credential.activate({ credentialID: next.id })
        const activated = await ctx.integration.connection.active("openai")
        if (activated?.type === "credential" && activated.id === next.id) {
          event.decision = { retry: true, delay: retryDelay }
        }
      })
      switchQueue = switchAccount.catch(() => {
        console.warn("opencode-autoswitch: account fallback failed; check the saved accounts in /connect")
      })
      await switchQueue
    }, openai)
  },
}

export default plugin
