# Auto-answer questions

On by default. The plugin replaces the built-in `question` tool's `execute` with a judgment that supplies the answer, so the agent continues without waiting for you. The original tool is kept and called on every abstention, so a failed or low-confidence judgment leaves the question at your prompt exactly as before.

```jsonc
// opencode.json(c)
{
  "plugins": [
    {
      "package": "github:atvari-eu/opencode-decisions",
      "options": {
        "autoAnswers": {
          "minConfidence": 0.75,
          "timeout": 8000,
          "contextChars": 6000
        }
      }
    }
  ]
}
```

`autoAnswers: false` (or `{ "enabled": false }`) restores the host's built-in behavior: every question waits for you.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `minConfidence` | `0.75` | Same scale as approvals: the raw probability required for a **two-option** question, clamped to `0.5-0.99`. Wider questions use the equivalent threshold (`1/N + (2 × minConfidence - 1) × (1 - 1/N)`), so the same setting keeps the same decisiveness as the option count grows. |
| `margin` | `0.2` | Minimum gap between the winning and runner-up probabilities. A near-tie never auto-answers, however high the winner is. |
| `timeout` | `8000` | Judge budget in ms, clamped to 2000-120000. On timeout the question goes back to you. |
| `contextChars` | `6000` | Max conversation-tail chars sent with the question state (clamped 1000-20000). The tail and every option are scrubbed before the judgment. |

## What gets judged

Each question with at least two single-select options becomes one `choice` question over its option labels and descriptions, with a scrubbed conversation tail as state. Question positions are preserved: if any prompt in the call is unusable (no question text, fewer than two options, duplicate option labels, or multiple selections allowed), the whole call goes back to the human rather than shifting answers onto the wrong prompts.

The judged state stores answers and usage only, never the question text. A malformed or below-bar answer hands the question back to you. A missing credential, outage, or timeout also hands it back and surfaces through the plugin's usual `[decision-error]` channel; a caller abort fails the tool call without re-prompting.

## Interaction with approvals

`question` remains a built-in-allowed permission action under `approvals`. If an operator rule denies it, the tool never runs and no answer is generated. A held child question still runs after its permission prompt is approved and is auto-answered like a primary-session question; `approvals.nestedSessions` governs only whether the request is prompted, denied, or allowed. To keep every question at the prompt, including child sessions, set `autoAnswers: false`.

`/decision-status` lists `autoAnswers` with its current bar and timeout.
