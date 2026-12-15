/** @jsxImportSource @opentui/solid */
// TUI footer marker for decision auto-routing. Routing parks judged
// cross-provider picks on a per-provider shadow entry and serves the picked
// model per request: the concrete model and effort arrive through the
// server's `route` event and are stored by tui.ts. The native model-switched
// row remains a fallback for hosts without that event surface; the server's
// `entries` registry lets that fallback label parked shadow sessions too.
// This panel is a pure renderer: it only reads stores, never subscribes.
import type { JSX } from "@opentui/solid"
import { footerAutoLabel } from "./logic"
import { DECISION_ROUTE_STORE_KEY, type DecisionRouteStore } from "./rpc"

export default {
  id: "atvari.jev.tui.footer",
  async setup(context: any) {
    const routeStore = (context.storage as any).memory(DECISION_ROUTE_STORE_KEY, {
      initial: { sessions: {} },
    }) as [DecisionRouteStore, unknown]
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
        // Server-published entry refs (route store): the fallback can label a
        // parked shadow session, which provider-locked matching cannot.
        const storedRefs = routeStore[0]?.entryRefs
        const entryRefs = storedRefs
          ? new Map(
              Object.entries(storedRefs).map(([key, entryKey]) => {
                const sep = key.indexOf("/")
                return [
                  key,
                  {
                    providerID: sep > 0 ? key.slice(0, sep) : key,
                    modelID: sep > 0 ? key.slice(sep + 1) : "",
                    key: String(entryKey),
                    title: String(entryKey),
                  },
                ]
              }),
            )
          : undefined
        const label = footerAutoLabel(current, lastSwitched, entryRefs)
        return <text>{label}</text>
      },
    })
    return async () => {
      unslot()
    }
  },
}
