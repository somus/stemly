# 0003 — Conditional LLM-vision QA as second-pass quality gate

Date: 2026-05-16
Status: Accepted

## Context

Today's Visual QA is heuristic: sample N frames, measure content coverage / center coverage / edge touching / sparse-or-tiny detection, and flag scenes whose metrics breach thresholds. This catches most catastrophic layout failures (blank frames, off-screen content, micro-text) but is blind to semantic problems: overlapping labels that don't trip the edge detector, formulas wrong-but-legible, a Template that simply doesn't fit the Topic, narration text that contradicts what's on screen.

A natural next step is to send the rendered contact sheet (sampled frames per Scene) to an LLM with vision and ask: "is this readable, on-topic, and not visually broken?" That solves the semantic gap but costs an extra API call per Explainer, adds latency, and burns budget on Explainers that were already fine.

## Decision

Run LLM-vision QA **conditionally**, not on every Explainer:

1. Heuristic QA runs first as today.
2. If a Scene **passes cleanly** (no warnings, all metrics inside tolerances), do nothing — ship as-is.
3. If a Scene shows **borderline metrics or non-fatal warnings** (e.g. content coverage near floor, marginal edge touching, low main-content coverage but no hard fail), escalate **that Scene's** contact-sheet frames to a Gemini-vision call. The vision call returns a per-Scene verdict: `pass | repair | hard_fail` plus a short reason.
4. The `repair` verdict triggers the existing scene-level repair path (same as a heuristic QA failure does today). `hard_fail` short-circuits to a render-error state shown to the Author with the reason.
5. If heuristic QA produces a **hard failure** (e.g. blank frame, complete edge breach), skip the vision call and go straight to repair — heuristics already gave a definitive answer.

The vision-call concurrency mirrors the per-Scene parallelism already in the render path. The cost ceiling per Explainer is therefore bounded: at most one vision call per Scene, only on borderline Scenes.

The vision prompt is part of the repo and asks specifically about: text overlap, off-screen content not caught by edges, fit-for-topic, and overall readability at typical playback distance. It is **not** asked to judge pedagogical correctness in v1 (that needs the Brief in context and would push us into a third role).

## Alternatives considered

- **Always run vision QA on every Explainer.** Highest quality bar, predictable latency hit (~3–6s), but burns API on majority of Explainers that were already fine. Rejected for v1 cost/latency profile.
- **Heuristic-only (status quo).** Simpler, faster, cheaper. Rejected because the failure modes we know we don't catch (semantic mismatch, overlap-without-edge-touch) are exactly the ones that make the product feel "AI-broken" to an Author.
- **Custom classifier instead of LLM.** Build/borrow OCR + bbox-overlap scoring. Cheap at runtime, expensive to build, mediocre signal. Rejected — the LLM is good enough and zero-build.
- **Run vision QA as a third stage *before* render, on the Storyboard preview.** Doesn't work — the thumbnails are static templates with overlaid labels, not yet a Manim frame, so there's nothing meaningful to judge.

## Consequences

- Per-Explainer cost depends on heuristic-QA hit rate. If the heuristics are tight, vision QA fires rarely and cost stays near zero. If heuristics are loose, every Explainer pays for vision.
- We must keep the heuristic thresholds honestly tuned — too lax means we lean on vision QA as a crutch; too strict means we burn vision API calls on healthy Scenes.
- The vision prompt + verdict schema becomes a tested contract. Drift in Gemini-vision behavior across model versions can change repair rates silently — needs a golden set of contact sheets with known-good verdicts.
- "Pedagogical correctness" QA is explicitly deferred. If/when added, it lives in its own stage with the Brief in context.
- This gate adds a third reason for an Explainer to enter the `repair` state (heuristic-fail, vision-repair, render-fail). Job state machine must reflect that.
