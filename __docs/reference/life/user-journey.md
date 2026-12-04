# Life App — User Journey

**Last Updated:** 2026-12-04
**Status:** Describes what the Life app does today. Planned work is tracked outside this repository.

---

## Ways in

| Entry point | How it happens |
|-------------|----------------|
| Direct URL `/life` | Bookmark or link on a household tablet. A user with no plan lands on a planless funnel on `/life/now`: one sentence and one button that leads to the coach. |
| Telegram nudge | A ceremony reminder or coach message with a "Begin" action. The action deep-links into the app. |
| Coach chat `/life/coach` | The household bot refers a life-adjacent question to the coach. |
| Weekly Review TV ritual | A separate surface. See [weekly-review.md](./weekly-review.md). |
| In-app notification | `useAppNotifications` renders the `notification` topic as a toast on any surface. |

## Onboarding

A planless user is routed to the coach, which leads onboarding. Plan views offer create-from-view, and `POST /plan/purpose` records the purpose statement. Each view with an empty state carries its own coach prompt.

## Daily loop

| Beat | What happens |
|------|--------------|
| Morning intention | A Telegram nudge opens the daily ceremony: active goals and yesterday's capture, one line of intentions, an energy level. |
| Midday glance | `/life/now` shows cadence position, the drift gauge, value allocation against declared ranks, goal progress bars and belief confidence chips. |
| Evening capture | A nudge echoes the morning's intentions. The reply is stored as free text and mood. Nothing derives rule outcomes from it yet, so rule counts stay at 0. |
| Coach on demand | `/life/coach` chats with full plan and lifelog context. Working memory persists across threads. The coach can update goals, log feedback and propose transitions. Each proposal needs confirmation. |
| Life events | During a check-in or retro the coach reads the recent calendar. `suggest_life_events` finds candidates (read-only). `add_life_event` records only what the user confirms, with the calendar item's date and summary kept as its signal, so a renamed event is not offered again. Past events only. |

The ceremony never guilt-trips a miss. A blank day stays blank.

## Weekly and longer cycles

The `cycle_retro` nudge opens the weekly retro: goal-by-goal progress, belief evidence collected that week, value drift for the cycle, and rule effectiveness. Rule effectiveness derives from each rule's trigger, follow and help counts through `Rule.effectivenessOf`, and reads `untested` until outcomes exist. Each step asks for a short reaction.

Monthly and seasonal ceremonies run on their own nudges. Beliefs untested for 60 days or more decay toward `dormant`.

The drift moment compares declared value ranks with where time went (Spearman correlation, shown as a gauge).

## Nudges

| Rule | Behavior |
|------|----------|
| Frequency | One nudge per ceremony per period. Completing the ceremony silences it. |
| Sources | Morning and evening ceremony nudges, weekly, monthly and seasonal ceremony nudges (scheduled in production), the coach `CadenceCheck` message, and the drift alert. |
| Drift alert | A nightly drift snapshot triggers it when a threshold is crossed between retros. A small-sample gate suppresses false positives. The alert names the drifting value and the time gap. |
| Routing | Ceremony nudges go to Telegram, push and the app. Drift alerts go to Telegram and the app. Everything else is app-only. |
| After a lapse | The Sunday retro nudge keeps firing, so the weekly ritual is the way back in. |

## See also

- [life-domain-architecture.md](./life-domain-architecture.md): the layer map behind every surface named here
- [weekly-review.md](./weekly-review.md): the TV ritual that feeds the weekly cycle
