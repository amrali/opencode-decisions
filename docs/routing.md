# Auto model routing

The decision model can pick how each turn runs: the reasoning effort and, optionally, the model. Model routing engages while the session sits on one of the plugin's picker entries: `Auto` or `Auto Review` (both registered by default), or while it rests on the real model a previous routed turn picked. A manual model pick always wins and stands routing down until an entry is selected again. On those entries effort routing is on by default (`effort.mode: "pair"`): the turn is routed to a `(model, level)` pair. For a hand-picked model it is opt-in via `effort.mode: "always"`, which then routes only that model's effort variant.

- Reasoning levels are the model's effort variants (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`). The host's thinking-off toggle id `none` is never routed: OpenCode replays a switch away from it as an invalid `output_config.effort` on the next request. Entry turns route the remaining levels by default (`"pair"`); `effort.mode: "always"` extends that to a hand-picked model, and `"off"` keeps entry turns model-only.
- When the host omits `Session.Info.model`, the prompt hook recovers the model from the prompt event or the active agent's configured model before judging. A session with no model anywhere logs one diagnostic and skips routing instead of bailing silently.
- `routes` is a record of routing meta models. `routes.default` ("Auto") and `routes.review` ("Auto Review") are built in and on by default; any other key registers an extra entry (`routes.triage`), which appears in the picker as `opencode-decisions/triage`. Each entry routes the model itself from its `candidates`: `provider/model` strings or `{ providerID, id }` objects. Typically a cheap fast model alongside the expensive one.
- An entry with `kind: "review"` (the built-in `routes.review`) routes from its own pool with review-oriented criteria. With `poolDisjoint: true` it can never offer a model that the `routes.default` pool holds; by default the two pools may overlap.
- `agents` is a record of **agent profiles**. `agents.build`, `agents.plan`, and `agents.explore` are built in; any other key registers a profile for that agent or subagent id. The session's active agent refines the routing question for its turn: a profile can replace the stance text, raise the pool's context floor, and keep the offered effort levels inside a band ([Agent profiles](#agent-profiles)). Routing still happens only through an entry; an agent with no profile changes nothing.
- Left unconfigured, an entry routes from a **default pool**: the chat models your session currently lists from every enabled provider (enabled, chat, tool-capable, and only from providers the host still serves), ranked by the public usage statistics behind [opencode.ai/data](https://opencode.ai/data). Both default pools skip the Console models gated behind a data-training opt-in: free tiers (`-free` ids or a $0 price) and `-contributor` models (`muse-spark-*-contributor`, `iceman-contributor-free`). Those answer with a data-policy error unless the matching Privacy switch is on, so list them under `candidates` to route to them with consent enabled. The review kind takes the strongest model and the best `value` of the top 18. The default kind takes the most-used model and the best `value` of the top 18. A `value` signal (benchmark strength divided by that real cost, with benchmark evidence required) is available on any cut via `pool.value` and is on both built-in cuts. Cost ranks by observed per-session cost, then by cache-adjusted token cost (measured token prices where reported, else list and cache-read prices weighted by the measured cache ratio, scaled by any time-based [models.dev v2](https://models.dev/experimental/v2.0/) pricing modifier in force, and by the Go plan's allowance factor where one is known); strength reads the benchmark rows on the models.dev catalog behind opencode.ai/data (one fetch for the whole catalog, cached for a day), keeps every 0-100 pass rate, and scores a model over the six single-version views opencode.ai/data shows, derived from the catalog as the most-reported version of each benchmark. A model's best run per view becomes a standard-deviation score against every catalog model reporting it, clipped to +/-2.5 and mapped through the normal CDF; the reported views are averaged, with thin coverage shrunk toward the neutral midpoint. A model with no core evidence ranks below every measured model. When no core view is usable, strength falls back to the original within-group percentile mean, then to the measured output price and list price. The default kind's picks are restricted to models with a large context window (at least 500k tokens); the filter falls back to the full remainder when it would leave the pool empty. The two built-in splits are disjoint only with the top-level `poolDisjoint: true` option; by default both entries may pick the same model (see below). Nothing is baked in; with no enabled chat provider in the session the pool is empty and routing stays off. The pool ranks chat models from every enabled provider. Leaderboard ids are matched structurally (free-tier alias, dated build suffix, provider segment, and the canonical id from the opencode.ai model catalog or a custom provider's `canonical` hint), never by a hard-coded model list, so an id the catalog cannot agree on is simply skipped. Only Console models are gated by the workspace training switches; a provider outside the statistics catalog keeps its own configured prices.
- With both on, an entry turn is one combined `(model, level)` question, not two competing decisions.
- The routing question carries a `<candidate-models>` block: per offered model, context window, output limit, list token prices, the OpenCode Go monthly allowance for `opencode-go` entries when known (with its multiple of list price under the configured `goPlan`) and the effective prices that multiple gives, the default-pool slot (`cheap`, `popular`, `strong` or `value`) when a pool picked the model, measured cache-hit share, public usage rank, relative benchmark strength (only when the model reports usable benchmarks), release month, and tool/image-input flags. The values come from the live model catalog and the opencode.ai/data snapshots the pools already use, with missing values omitted rather than guessed; the monthly allowance is fetched from the [Go models endpoint](https://opencode.ai/inference/go/v1/models) and cached for a day. Time-based [models.dev v2](https://models.dev/experimental/v2.0/) price modifiers are read from each enabled provider's shard, cached for a day, and applied to default-pool cost ranking, not to these candidate facts.
- Candidates are validated against your model catalog first; unusable ones are dropped, and routing stays off when none remain. A candidate whose provider the host denies (`enabled_providers`, `disabled_providers`, or a `provider.use` policy) is dropped the same way: the policy transform removes denied providers from the provider registry, while the model catalog can still list their rows, so pools and candidates are checked against the registry too. A registry without the per-provider `activation` field, or an empty one, decides nothing (fail open); the gate is re-read with the model catalog on every routed prompt, so providers that register after plugin setup are honoured once both the registry and the catalog see them. `/decision-models` applies the same gate to its decision-model candidates: the provider registry at the plugin's location is authoritative, and a decidable model catalog of all types can only narrow it (a bare ref counts as `opencode`). A stored pin still judges through its own ref.
- Fail-safe: an unreachable endpoint, an 8 s timeout, or an uninterpretable answer keeps the turn on its base model; low confidence keeps the current pick. Between two plausible picks the cheaper one is preferred - a cheap turn can escalate later, wasted thinking cannot be taken back.
- A `switchModel` call appends OpenCode's native `model-switched` status line. Those now happen only when routing changes provider; same-provider model and effort changes are applied by `experimental.model.resolve` without a switch. The footer and `/decision-status` show the resolved model and effort through a UI-only event, and assistant messages carry the model, variant, usage and cost of the model that actually answered.

## Routing entries (meta models)

`routes` is a record of pseudo-model entries. Two are built in:

| Key | Picker id | Default name | Kind |
| --- | --- | --- | --- |
| `default` | `opencode-decisions/auto` | `Auto` | `default` |
| `review` | `opencode-decisions/auto-review` | `Auto Review` | `review` |

Both are enabled by default. Any other key registers an extra entry: `"routes": { "triage": { "candidates": [...] } }` appears as `opencode-decisions/triage`. Selecting an entry is how routing is armed; each prompt is routed to a real `(model, effort)` pair and the session stays on that pick at idle. That is also the resting state for background results: a background-result wake uses the session's current model without running the prompt hook, so sitting on the real pick avoids the closed-port pseudo-model entirely. Synthetic turns this plugin posts (done-check notices, compact summaries) still step off an entry first when a session has not been routed yet.

Every entry accepts the same fields: `kind` (`default` or `review`), `name`, `aliases`, `candidates`, `favorites`, `pool`, `fallback`, and `minConfidence`. An entry is on unless its key is set to `false`. The built-in cuts live on the built-in entries: `routes.default.pool` (`1 popular + 1 value`) and `routes.review.pool` (`1 strong + 1 value`). Every entry's `pool` accepts the same shape, so a custom entry inlines its own cut ([Pool cuts](#pool-cuts)).

- With no `candidates` and no enabled source (or with `pool: true`), the pool is the session's live chat-model catalog across every enabled provider, ranked by the public usage leaderboard. A `default`-kind entry takes the most-used and the best value of its window, restricted to large models (>= 500k context) and with Console free and training-consent models removed. A `review`-kind entry takes the strongest and the best value of its window, without a size floor by default. Set `candidates` (or a source) to pin the pool instead; `pool: false` turns it off for that entry, and `pool: { ... }` inlines that entry's own cut for any kind.
- `routes.<id>.name` sets the display name; `routes.<id>.aliases` adds search aliases (shown in the name, e.g. `Auto (Decision)`), because the picker search only matches model and provider names. A custom entry defaults its name to its key.
- `routes.<id>.fallback` names the real model used when a turn on that entry cannot be routed. Without it, the session's last-used model is the fallback, but only when that model is in the entry's pool or sources; a fresh session falls back to its first named candidate. Apart from its configured fallback, an auto entry never runs a model outside its pool or sources.
- `"routes": { "<id>": false }` drops an entry. `"routes": false` disables every entry. The entry stays listed in `/decision-status` as `off`.
- The routing decision is cached per prompt: repeating a prompt costs nothing; each new prompt costs one decision model round-trip (8 s cap).

### The `review` entry

`opencode-decisions/auto-review` is the built-in review entry. It uses the same routing engine but a review-oriented question: correctness, thoroughness, and finding subtle defects outrank cost, and non-trivial reviews are steered toward higher reasoning effort.

Its pool is disjoint from the `default` entry's pool only with the top-level `poolDisjoint: true` option (default `false`). When enabled, after explicit candidates, pool picks, and favorites are merged, every model `routes.default` can route to - including its `fallback` - is removed from the review pool. If that leaves nothing, the review entry cannot route and follows its own fallback/emergency chain. A configured review fallback that belongs to the default pool is ignored for the same reason. Custom entries with `kind: "review"` follow the same rule; extra `default`-kind entries do not subtract each other, so pin their `candidates` when they must not overlap.

- With no `candidates` and no enabled source, the review entry derives its own default pool: the strongest (by benchmark score, falling back to output price) and the best value of its window (top 18 by default), with Console free and training-consent models removed; by default the default entry picks over the same window, and only `poolDisjoint: true` reserves review's picks for itself.
- `routes.review` is on by default; set `"routes": { "review": false }` to drop the entry.
- Selecting `Auto Review` engages review routing; the route pin records which entry the pick came from, so selecting `Auto` or `Auto Review` explicitly is what switches between them.
- A review turn with no unique candidates left falls back exactly like the default entry: configured fallback, then the session's last-used real model when it is in the review pool, then the first pool entry.

## Agent profiles

Routing also reads the session's **active agent** (`Session.Info.agent`): `build`, `plan`, `explore`, or any custom subagent id. The agent is the stance the user already chose, so a profile can refine the question without changing which entry or pool the turn routes through. A child session that inherits the `Auto` entry is routed with its own agent id (`explore`, or a custom subagent), so the same mechanism covers subagents; a child session on a model of its own is left alone unless `effort.mode` is `"always"`, and an agent with no profile (for example `general`) keeps the entry's criteria.

Built-in profiles (`agents` is a record of profiles keyed by agent id; three are built in):

| Agent | Stance | Effort band | Context floor |
| --- | --- | --- | --- |
| `build` | baseline: the entry kind's criteria | none | the entry's own |
| `plan` | scoping, decomposition, unknowns and risks before code | at least `medium` | 200k (applied only when above the entry's floor) |
| `explore` | search and read; cheapest model that follows instructions | `low` to `medium` | the entry's own |

Each field is optional:

- `criteria` replaces the entry kind's instruction text for this turn. It is the full stance, not a sentence appended to the kind's text. A `@name` value references a named stance (`@review`, `@plan`, `@explore`) instead of pasting its text; `@default` or `@build` restores the entry kind's baseline text.
- `minContext` is an additional context floor applied to the entry's pool cut. It only raises the entry's own floor (a lower value never weakens the entry's cut), and it has no effect on explicit `candidates`, which are pinned as written.
- `effort` bands the offered `(model, level)` options. `{ "min": "medium" }` keeps medium and above, `{ "max": "low" }` keeps low and below, and `{ "min": "medium", "max": "high" }` keeps both ends. A single level string (`"effort": "high"`) is shorthand for a floor. Options outside the band are not offered, so the judge cannot pick them. When a model lists no level inside the band, its nearest level survives rather than the model dropping out. The band also applies when effort routing runs without model routing (no usable candidates). `effort` also accepts `mode` (`"always"`, `"pair"`, or `"off"`) to override the global `effort.mode` for that agent, and `false` to disable effort routing for it. An agent whose mode is `always` has its hand-picked model's effort routed even when the global mode is `pair` or `off`, switching the session's variant for cross-provider picks; same-provider picks apply the variant to each request without changing the selection. When the band leaves exactly one level, the judge call is skipped and that level is kept or applied directly.

Agents are matched by exact id from the live session; stances are never inferred from names. An absent or unmapped agent leaves routing exactly as configured. Add any other agent or subagent the same way, for example a custom review agent:

```jsonc
"agents": {
  "review": {
    "criteria": "@review",
    "effort": { "min": "medium" }
  },
  "my-planner": { "criteria": "@plan", "minContext": 320000 }
}
```

`@review` is a named stance, not an agent the plugin defines: OpenCode ships no `review` agent, so nothing acts on it until you create that agent yourself. The text it resolves to reads:

> This is a REVIEW turn: the assistant is inspecting a change for defects. Prioritize correctness, thoroughness, and subtle problems over speed and price: pick the model with the strongest reasoning and enough context to hold the whole diff and the code it touches, and use enough effort to catch what a quick skim misses.

The other named stances are the built-in texts of `plan` and `explore`, so a custom plan-like subagent can share the plan wording without copying it. `@default` and its alias `@build` are baselines rather than texts: they clear the profile's criteria so the entry kind's own text applies, which is how a built-in stance is turned off again (`"plan": { "criteria": "@default" }`). An unknown `@name` logs a warning and leaves the profile's criteria unchanged.

`"agents": { "<id>": false }` drops one profile (including a built-in), and `"agents": false` disables every profile. A user entry merges over the built-in for the same id, so overriding just `effort` keeps the built-in criteria and floor. Precedence: the entry owns the pool and candidates; the agent profile owns the stance text, the added context floor, the effort band, and the per-agent effort mode. When both apply, the profile wins on those four.

## Candidate sources

Besides the static list, an entry can draw from what the session already knows:

- `"favorites": true` merges the models starred in OpenCode's model picker.
- `"pool": true` merges the session's chat-model pool into the entry's configured candidates. `false` disables the pool for that entry; absent keeps the implicit rule (the pool applies only when the entry has no candidates and no other source); an object (`{ "cheap": 2, "strong": 1 }`) inlines that entry's own cut. The pool ranks every chat model the host serves, across all providers, gated by the host's provider allowlist. The `poolProvider` option can tie it to one provider id: `"opencode-go"` keeps only that plan's entries. Models from providers the statistics catalog does not know (user-configured providers) keep their own configured prices; the public leaderboard still supplies usage and benchmark signals.

Sources are off unless enabled, additive to `candidates`, and fail open when the underlying file is unreadable. The leaderboard is fetched once per process and snapshotted. Each entry can enable its own `favorites` and `pool`; the process reads the favorites snapshot once and derives each entry's pool from it. New favorites appear after a restart; per-prompt routing then costs no extra I/O. `/decision-status` shows the resolved pool for every entry.

## Pool cuts

Every entry carries its own cut under its `pool` key; there is no separate pool registry. The two built-in cuts are the defaults:

| Entry | Default cut | Window | Context floor |
| --- | --- | --- | --- |
| `routes.default.pool` | `1 popular + 1 value` | top 18 | 500k |
| `routes.review.pool` | `1 strong + 1 value` | top 18 | none |

A cut accepts `cheap`, `popular`, `strong`, `value`, `topK` (the leaderboard window it picks from, clamped 1-40), and `minContext` (context floor, `0` disables it). Omitted fields keep the kind's built-in value, so `"pool": { "strong": 3 }` only changes strength. `value` counts strength-per-cost picks; it defaults to `1` on both built-in cuts, and a model without benchmark evidence cannot fill a value slot.

- `pool: true` (or an absent pool on a bare entry) uses the built-in cut for the entry's `kind`, so editing `routes.default.pool` also shapes every other `default`-kind entry that takes the kind cut.
- `pool: { ... }` on a custom entry is that entry's own cut: an independent slice of the same ranked window, which may overlap the built-in cuts. Review-kind entries subtract the `default` entry's pool at route time only with `poolDisjoint: true`.
- `pool: false` turns the pool off for that entry. An entry with no `candidates` and no source then has nothing to route to and uses its fallback chain.

An inlined cut does not replace `kind`: the entry keeps the review criteria, and `kind` still decides which built-in cut `pool: true` inherits. Review/default disjointness stays a `poolDisjoint` option, not a property of the kind.

## How a pool is ordered

The window and the picks inside it are built in this order:

1. **Membership is usage.** The pool is the session's live chat-model catalog across every enabled provider, matched against the public leaderboard, in leaderboard rank order and truncated to the split's `topK`. A model the leaderboard does not list is not in the pool at all. If nothing matches (the fetch failed, or no catalog model is ranked), the window fails open to the whole pool sorted by blended price, so routing still has candidates.
2. **One model, one provider.** When both `opencode` and `opencode-go` list the same model id, the cheaper entry (by listed price) represents it.
3. **Cheap, then popular, then strong, then value.** Each split fills its `cheap` slots by ascending real cost (session cost, else cache-adjusted input plus output; ties by model id), then its `popular` slots from the rest in leaderboard order, then its `strong` slots by benchmark strength (ties toward the better usage rank, then model id), then its `value` slots by strength divided by that same real cost. Models without benchmark evidence, or with an unknown cost, cannot fill a value slot. A model already taken by a slot cannot fill another.
4. **Order survives into the candidates.** The picks are appended to the entry after its explicit `candidates`, in that same cheap/popular/strong/value sequence, so "the first pool entry" in a fallback chain is the first slot pick (the most-used model on the built-in default cut). `/decision-status` prints the resolved list in this order.
5. **The full ranking is inspectable.** `/decision-status`'s pool-ranking section ranks the default cut's routing window (topK by usage, context-floored) by each axis: `cheap` by real cost, `popular` by leaderboard order, `strong` by the same curated-view strength scores the cuts compare, and `value` by that score divided by real cost (unscored models are left out). Ties follow the cut comparators, so the lists agree with the picks. Every routing entry that can route to a model marks it with the entry's title (`(Auto)` for the default cut's slots). With `poolDisjoint: true`, review-kind routes are marked with an asterisk (`Auto Review*`) and an exclusion legend, because their models are excluded from the default cut; a custom route's mark is plain overlap. Consent-blocked models are never ranked and are listed separately; with no usable leaderboard the window fails open to the whole pool ranked by cost. Press `p` to expand.

## Prompt-cache stickiness

Switching models mid-session discards the prompt cache the current model has built up. Routing therefore holds a model switch while that cache is expected to be alive: the judge still runs every turn, but a pick that would change the model keeps the current one instead. The held model still gets the effort the judge chose: in pair mode a judged effort level is applied to the served model, mapped to its nearest offered level when that exact level is unavailable, and applied regardless of confidence. A target with no effort level (a plain model switch) has nothing to carry over, so the whole pick holds; model-only entries behave the same way. Same-model effort changes are unaffected. There is no confidence override on the held model: a very confident pick is held too. Selecting `Auto` or `Auto Review` still places the first pick, since no routed model has a cache to preserve yet; the freeze applies to later turns on that pick. Manual picks still stand routing down as before.

The lifetime comes from the served model's own `settings.cache.ttl` when OpenCode declares one (a models.dev duration such as `5m` or `1h`). Most models declare none today, so the plugin falls back to a compiled provider default and then to the `cacheTtlMs` option, five minutes by default; set it to `0` to restore the old always-switch behavior, which wins over every other source. The built-in defaults are doc-compiled because no catalog publishes defaults (models.dev v2, OpenRouter and LiteLLM carry capability or pricing data only): `openai` 30 minutes (GPT-5.6+ default minimum lifetime; older models run 5-10m in-memory, so 30m errs safe) and `anthropic` 5 minutes, re-checked 2026-12-14 against the OpenAI and Anthropic prompt-caching guides. Providers without a published number fall straight to the option.

The plugin also measures the lane it is talking to. Every cache read a turn receives proves the entry was still alive at that turn's start, so the gap between a read and the previous cache touch on the same `provider/model` lane is a measured lower bound on that lane's lifetime; samples are derived from the session transcript on every turn and the longest proven gap per lane is remembered for the process. A measured gap extends the undeclared estimate (provider default or option) up to the proof, which is how lanes that publish nothing (Console routes, Munito, Mistral, Z.AI) can still be held accurately; it never shortens a source, and an explicitly set `cacheTtlMs` caps the measurement instead of being extended by it. Nothing is persisted beyond the process, and a lane with no measured reads behaves exactly as before. `/decision-status` shows the measured lane count and the longest proven gap under `cacheObserved`. The cache's timer starts at the request that last wrote or read the entry, so that turn's `time.created` is the anchor. There is no way for a plugin to read a provider's live cache state: response headers do not carry a cache lifetime, models.dev does not publish one, and the cache APIs are provider-specific. The anchor plus TTL is an estimate, not a cache query. If the model has `settings.cache.warming` enabled, OpenCode's keepalives refresh an existing entry for the warming duration after the last active request (host default 30 minutes, overridable per model), so an already-warmed cache stays warm past the TTL up to that bound, but a session with no cache activity is still cold; warming responses are discarded and add no transcript rows, so they never move the anchor. The check follows the model that actually served the previous turn: for a same-provider pick that is the cached pick, not the session's visible selection, so holding a pick never quietly swaps it back to the selection. `/decision-status` shows the fallback TTL in force.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `routes` | `{ "default": {}, "review": {} }` | Record of routing meta models. `false` disables every entry. Built-in keys `default` and `review` keep the picker ids `opencode-decisions/auto` and `opencode-decisions/auto-review`; any other key registers `opencode-decisions/<key>` after them. |
| `routes.<id>.kind` | `default` (`review` for the `review` key) | `default` or `review`. Sets the routing criteria (a review turn is judged for correctness and thoroughness), selects the built-in cut that `pool: true` inherits, and with `poolDisjoint: true` keeps review-kind pools disjoint from the `default` entry's pool. An inlined cut replaces only that cut ([Pool cuts](#pool-cuts)). |
| `routes.<id>.name` | `Auto` / `Auto Review` / the key | Picker display name. |
| `routes.<id>.aliases` | `[]` | Extra search aliases, shown as a name suffix (`Auto (Decision)`). |
| `routes.<id>.candidates` | `[]` | Models decision model may route to (`provider/model` strings or `{ providerID, id }`). Empty with no source = Console default pool. |
| `routes.<id>.favorites` | `false` | Merge your TUI-favorite models into this entry's pool. |
| `routes.<id>.pool` | `{}` | The session-wide pool source and this entry's own cut (omitted fields keep the kind default). Set `false` to disable the pool for this entry; `true` uses the kind's built-in cut instead. |
| `routes.<id>.pool.cheap` | `0` (`1` for `review`) | Lowest-real-cost picks; `0` disables the cost axis. |
| `routes.<id>.pool.popular` | `1` | Highest-public-usage picks left after the cost picks. |
| `routes.<id>.pool.strong` | `0` (`1` for `review`) | Strongest picks left after cost and usage. |
| `routes.<id>.pool.value` | `1` | Best strength-per-cost picks left after cost, usage and strength; models without benchmark evidence are excluded. |
| `routes.<id>.pool.topK` | `18` | Leaderboard-ranked window this cut picks from, clamped 1-40. |
| `routes.<id>.pool.minContext` | `500000` (`0` for `review`) | Context floor for the cut; `0` disables it. |
| `routes.<id>.minConfidence` | `0.45` | Minimum confidence required to switch model; clamped 0.25-0.99. Pair mode splits probability across many options, so a pick needs a lower bar than a simple verdict would. |
| `routes.<id>.fallback` | - | Real model (`provider/model`) switched to when a turn on this entry cannot be routed; without it the session's last-used model is the fallback when it is in the entry's pool. |
| `agents` | `{ "build": {}, "plan": {}, "explore": {} }` | Record of agent profiles keyed by OpenCode agent id. Omitted or `true` uses the built-in set; `false` disables every profile. Built-in keys `build`, `plan`, and `explore` carry the stances above; any other key registers a profile for that agent or subagent id. |
| `agents.<id>.criteria` | `@build` for `build`, `@plan` for `plan`, `@explore` for `explore`, `@default` for other ids | Full routing instruction text for the agent's turns; replaces the entry kind's criteria. Each built-in defaults to its own named stance, and any other id defaults to `@default`; both `@build` and `@default` are the baseline, so the entry's text applies. A `@name` value references a named stance (`@review`, `@plan`, `@explore`); `@default`/`@build` restores the baseline. |
| `agents.<id>.minContext` | `0` (`200000` for `plan`) | Additional pool context floor; only raises the entry's floor. |
| `agents.<id>.effort` | none (`{ "min": "medium" }` for `plan`, `{ "min": "low", "max": "medium" }` for `explore`) | Effort band for offered options: `{ min, max }` or a level string (a floor). `false` clears it. |
| `effort.mode` | `"pair"` | Effort routing. `"pair"` pairs the model with a level on entry turns and leaves a hand-picked model alone; `"always"` also routes the effort variant of a hand-picked model; `"off"` turns effort routing off everywhere. An unknown value falls back to `"pair"` and logs a warning. |
| `effort.minConfidence` | `0.45` | Minimum confidence required to switch the reasoning variant. |
| `cacheTtlMs` | `300000` (5 min) | Fallback prompt-cache lifetime for model-switch stickiness. `0` disables the gate entirely, even when the model declares a `settings.cache.ttl`. Precedence: a model's declared `settings.cache.ttl` wins, then the compiled provider default (`openai` 30m, `anthropic` 5m), then this option; when set explicitly it also caps the measured-hits extension instead of being extended by it. [Prompt-cache stickiness](#prompt-cache-stickiness) |
| `goPlan` | `"go"` | Which OpenCode Go plan's monthly allowance prices the pool and the candidate rows: `"go"` ($10/mo), `"go-plus"` ($40/mo), or `"go-teams"` ($20/member/mo). The plan's price over a model's allowance turns its list price into the effective price the cheap axis and the judge see. Allowances ride only `opencode-go` entries, never the pay-as-you-go `opencode` provider; an unknown value keeps the default and logs a warning. |
| `poolProvider` | both | Restricts the pool to one host provider id, for example `"opencode-go"` (the OpenCode Go plan) or `"deepseek"`. Unset keeps every enabled provider; a blank value logs a hint. Use `"opencode-go"` when your workspace runs on a Go plan, so the pay-as-you-go catalog's plan-external models stay out of routing and `/decision-status`. |
| `poolDisjoint` | `false` | When `true`, review-kind pools subtract the `default` entry's candidates, pool, sources and fallback, and the two built-in cuts are disjoint. Default `false` lets both entries route to the same model. |
| `benchmarkViews` | `6` | How many of the most-reported benchmark views the strong and value axes compare, clamped to 1-40. Higher values favor models with broad benchmark coverage. |

The routing options live under `routes` because `model` is the judgment-model override (a string); one key must never carry a string and an object meaning.

## Deprecated and removed

These still load, but each logs a one-line notice; use the documented shape instead.

- `auto`: alias for `routes`. Ignored when `routes` is set.
- `effort.auto` (boolean): alias for `effort.mode`; `true` maps to `"always"`, `false` to `"off"`. `mode` wins when both are set.
- A flat legacy object (the old per-entry fields directly under `auto`, or directly under `routes`) is read as `routes.default`.
- `pools` (top-level): removed. Pool shapes are inlined on `routes.<id>.pool`, so there is no shared registry to select from.
- `routes.<id>.pool` as a string (`"big"`): named pools are gone. The string warns and fails closed; inline the cut as an object, or use `true` for the kind's built-in cut.
- `routes.<id>.sources`: removed. `favorites` and `pool` moved onto the entry itself; a leftover `sources` object warns and contributes nothing.
