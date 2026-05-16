# 0004 — Free-text Prompt with Example Chips (no curriculum picker in v1)

Date: 2026-05-16
Status: Accepted

## Context

Early in product discussion the input model was framed as a hybrid: a Curriculum picker (Board → Class → Subject → Chapter → Topic) for Indian K-12 teachers, plus an optional free-text Prompt Refinement on top of a per-Topic Prompt Seed. That hybrid presumed two things that were later walked back:

1. **K-12-only positioning.** The project owner repositioned Stemly as a *general* math/educational explainer generator, not a K-12 tool. A board/class hierarchy doesn't fit a general-purpose tool — a content creator making a Manim explainer of, say, public-key cryptography or stoichiometry has no Board/Class to pick.
2. **Curriculum dataset readiness.** Even narrowed to NCERT Class 8–10 Math+Science, the picker requires ~300 hand-authored Topic entries with Prompt Seeds before v1 ships. That's meaningful upfront work for a positioning the project no longer holds.

At the same time, the **deterministic Topic→Template routing** in the experiment (e.g. forcing Pythagorean prompts to `triangle_intro` / `area_squares` / `equation_summary`) was a real reliability win. Throwing the picker out without a replacement for that routing signal risks regressing on Explainer quality for the topics we already know work well.

## Decision

v1 ships **free-text Prompt as the only required input**, with **curated Example Chips** acting as one-click prefills:

- A single textarea is the primary input. The Author types whatever they want explained.
- Below the textarea, ~20 hand-curated **Example Chips** appear as clickable suggestions ("Pythagorean theorem", "Photosynthesis", "Supply and demand", "Binary search", "Newton's second law", …). Clicking a chip pre-fills the textarea with a known-good Prompt that we have validated against Stage 1 and the deterministic routing. The Author may submit as-is or edit.
- **No Board / Class / Subject / Chapter hierarchy.** No Curriculum tree exists in the codebase or the DB. The word "Topic" survives only as an informal label in filenames and job metadata.
- **Deterministic routing** survives — but it now keys off the Prompt's normalized text (regex / keyword match) rather than off a Topic ID, just as the experiment does today. Example Chips' Prompts are written so that they reliably hit the right deterministic route.

## Alternatives considered

- **Curriculum picker with narrow hand-authored NCERT seed.** Best when the product is K-12-positioned. Rejected because the project owner repositioned away from K-12.
- **Curriculum picker with broad NCERT seed.** Same problem at higher cost.
- **Empty tree at repo level; populate via an opt-in Hugging Face curriculum dataset.** Decouples data from code at the cost of an external dependency. Premature for v1 — we'd be building infrastructure for users we don't yet have.
- **Free-text only, no Example Chips.** Workable but bad first-run UX. The chips also serve as the smoke-test corpus and as a free "what does this thing do?" demo on the empty-state screen.

## Consequences

- Day-one Authors land on a textarea and an Example Chip palette. Zero hierarchy to learn.
- The Example Chips list becomes a maintained asset — adding/removing chips is a deliberate change, and each chip's Prompt must continue to route deterministically as templates evolve.
- Deterministic routing logic stays in TypeScript (keyword/regex over Prompt text), not in a Topic-ID lookup. Adding new deterministic routes requires editing code, not a curriculum row.
- If the project ever sprouts a K-12 SaaS layer later, a Curriculum picker can be added as a separate input surface that emits a Prompt into the same Stage 1 — this ADR does not block that.
- The Brief in the Lesson Plan (Stage 1) has to do more work: it derives audience and learning objective from a free-text Prompt rather than from a Curriculum context. The Stage 1 prompt explicitly asks for those fields so they don't go missing.
