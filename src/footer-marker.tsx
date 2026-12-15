/** @jsxImportSource @opentui/solid */
// TUI footer marker for decision auto-routing. Routing no longer re-parks at idle,
// so the session rests on a real model: the concrete model and effort arrive
// through the server's `route` event and are stored by tui.ts. The native
// model-switched row remains a fallback for hosts without that event surface.
// This panel is a pure renderer: it only reads stores, never subscribes.
import type { JSX } from "@opentui/solid"
import { footerAutoLabel } from "./logic"
import { DECISION_ROUTE_STORE_KEY } from "./rpc"

export default {
  id: "atvari.decision.tui.footer",
  async setup(context: any) {
    const routeStore = (context.storage as any).memory(DECISION_ROUTE_STORE_KEY, {
      initial: { sessions: {} },
    }) as [
      { sessions?: Record<string, { model: string; variant?: string; entry?: string }> },
      unknown,
    ]
    const unslot = context.ui.slot({
      append: "prompt.footer.status",
      render: (input: { sessionID?: string }) => {
        const routed = input?.sessionID ? routeStore[0]?.sessions?.[input.sessionID] : undefined
        if (routed?.model) {
          const id = routed.model.slice(routed.model.indexOf("/") + 1)
          const variant = routed.variant && routed.variant !== "default" ? `@${routed.variant}` : ""
          return <text>{`(auto:${id}${variant})`}</text>
        }
        const current = context.ui.model.current()
        const rows = input?.sessionID ? context.data.session.message.list(input.sessionID) : undefined
        let lastSwitched: { model: any; previous?: any } | undefined
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const message = row?.info ?? row
            if (message?.type === "model-switched") lastSwitched = message
          }
        }
        const label = footerAutoLabel(current, lastSwitched)
        return <text>{label}</text>
      },
    })
    return async () => {
      unslot()
    }
  },
}
