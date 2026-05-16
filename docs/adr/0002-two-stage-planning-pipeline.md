# 0002 — Two-stage LLM planning pipeline with Approval gate

Date: 2026-05-16
Status: Accepted

## Context

The experiment prototype produces a full `scene_spec.json` in a single Gemini call: template choices, labels, narration, and animation recipe all at once. The Author has no chance to intervene before render. Render is the most expensive step in the pipeline (Manim CPU + FFmpeg + Sarvam TTS API calls), so a bad plan is paid for in full before the Author can react.

The status doc identifies adding a planning stage as a key quality lever (see "Add a Lesson Planning Stage"). At the same time, we have decided (see `CONTEXT.md`) on a **Storyboard-first** UX: the Author reviews a Storyboard and approves before render.

Both signals push toward the same restructure: split the planning into a cheap "what are we explaining" stage and an expensive "how do we render it" stage, with the Author's Approval as the gate between them.

## Decision

Planning is split into **two LLM stages** with an Approval gate:

**Stage 1 — Lesson Plan.** One Gemini call. Input: Prompt (plus any Prompt Refinement). Output:
- a **Brief**: target audience, single learning objective, common misconception(s) to defuse;
- a **Storyboard**: an ordered list of 3 to 6 Scenes — for each, a one-line beat, the chosen Template (from the fixed catalog), and a draft narration block.

No labels, no data fields, no Manim, no TTS. The artifact is small text JSON; iterating is cheap.

**Approval gate.** The Author reviews the Storyboard in the UI. They may:
- rewrite a Scene's draft narration in place (no LLM call), or
- regenerate one Scene with an optional hint (Stage 1 re-runs for that single Scene; rest are untouched).

The job sits in state `lesson_plan` until the Author hits Approve.

**Stage 2 — Visual Spec.** One Gemini call. Input: the approved Lesson Plan plus the Brief. Output: the full `scene_spec.json` the renderer consumes — Template labels, template-specific data, finalized narration, animation recipe per Scene. The Scene count, Template choices, and overall narrative shape are pinned by Stage 1 and **not** allowed to change in Stage 2.

Render, TTS, and QA only begin after Stage 2 returns.

## Alternatives considered

- **Status quo single call.** Cheapest, fastest, and most easily implemented. Rejected because it removes the Approval gate entirely and pays the full render bill on every bad plan. Also makes per-Scene regen redundantly expensive.
- **Three-stage (Brief → Storyboard → Visual Spec).** Cleanest separation. Rejected for v1 — the Brief and Storyboard are small enough to come out of a single Stage 1 call without quality loss, and we'd rather not introduce a third Author-facing screen.
- **Single call + "narration polish" pass.** Doesn't solve the Approval-before-render problem; only improves tone of narration. Orthogonal.

## Consequences

- Two LLM calls per Explainer instead of one. Stage 1 is small (text-only Storyboard); Stage 2 is comparable to today's single call. Net cost increase per Explainer is modest.
- Approval is a hard product gate. We must keep the Storyboard UI fast enough that the Author doesn't dread it.
- Per-Scene regen is much cheaper — it only re-runs Stage 1 for one Scene, not Stage 2 and not render.
- Stage 2 has tighter constraints (Template + beat already locked), which should improve label/data generation reliability vs. the current single-call pipeline.
- Existing deterministic routing (e.g. the forced Pythagorean → `triangle_intro` / `area_squares` / `equation_summary` chain) moves from being a post-processing override to a Stage 1 constraint — same effect, cleaner home.
- If Stage 1 ever needs to be replaced or rerouted independently (e.g. an offline Topic→Storyboard cache), the seam already exists.
