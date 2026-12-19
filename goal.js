/** @typedef {{ id: string, status: string, reason?: string, updatedAt: number }} Goal */
/** @typedef {{ sessionID: string }} GoalInput */
/** @typedef {{ sessionID: string, goal: Goal | null }} GoalChanged */

/**
 * @template T
 * @param {(value: any) => value is T} matches
 */
function schema(matches) {
  return {
    "~standard": {
      version: /** @type {const} */ (1),
      vendor: "opencode-autoswitch",
      /** @param {unknown} value */
      validate(value) {
        return matches(value) ? { value } : { issues: [{ message: "Invalid goal RPC data" }] }
      },
    },
  }
}

/** @param {any} value @returns {value is Goal | null} */
function isGoal(value) {
  return value === null || (typeof value?.id === "string" && typeof value.status === "string" &&
    typeof value.updatedAt === "number" && (value.reason === undefined || typeof value.reason === "string"))
}

// Read only the fields needed from OpenCode's built-in goal RPC.
const goalDefinition = {
  id: "opencode.goal",
  methods: {
    get: {
      input: schema(/** @param {any} value @returns {value is GoalInput} */ (value) => typeof value?.sessionID === "string"),
      output: schema(isGoal),
    },
  },
  events: {
    changed: {
      schema: schema(/** @param {any} value @returns {value is GoalChanged} */ (value) =>
        typeof value?.sessionID === "string" && isGoal(value.goal)),
    },
  },
}

/** @param {import("@opencode/plugin").Plugin.Context} ctx */
export function watchGoals(ctx) {
  const goals = ctx.rpc(goalDefinition)
  /** @type {Map<string, { id: string, reason: string }>} */
  const pending = new Map()
  const dispose = goals.events.on("changed", async ({ data: { sessionID, goal } }) => {
    if (typeof sessionID !== "string" || !isGoal(goal)) return
    const expected = pending.get(sessionID)
    if (!expected) return
    if (goal?.id === expected.id && goal.status === "active") return
    pending.delete(sessionID)
    if (goal?.id !== expected.id || goal.status !== "paused" || goal.reason !== expected.reason) return

    try {
      await ctx.session.wait({ sessionID })
      const current = await goals.get({ sessionID })
      if (!isGoal(current) || current?.id !== goal.id || current.updatedAt !== goal.updatedAt ||
          current.status !== "paused" || current.reason !== goal.reason) return
      await ctx.session.command({ sessionID, name: "goal", text: "resume" })
    } catch {
      console.warn("opencode-autoswitch: could not resume the goal; use /goal resume to continue it")
    }
  })
  return {
    /** @param {string} sessionID @param {string} message */
    async arm(sessionID, message) {
      try {
        const goal = await goals.get({ sessionID })
        if (isGoal(goal) && goal?.status === "active") {
          pending.set(sessionID, { id: goal.id, reason: `The session failed: ${message}` })
        }
      } catch {
        // Goal support is optional; normal step retries still work.
      }
    },
    /** @param {string} sessionID */
    clear(sessionID) {
      pending.delete(sessionID)
    },
    dispose,
  }
}
