# Stemly Domain Glossary

Canonical terms for the Stemly product. Implementation details live in code; this file holds language only.

## Project shape

Stemly is shipped as a **pure open-source repository**, run locally. No hosted SaaS, no auth gates, no payment, no central DB of users. The Operator (see below) clones the repo, supplies their own Gemini and Sarvam keys, and runs the stack on their own machine.

The whole product runs as a **single TanStack Start app on Bun** — UI, server functions, Manim/FFmpeg/Sarvam orchestration, all one process. Primary install path is `docker compose up`; host install (`bun run dev`) is documented as an alternative. See `docs/adr/0001-tanstack-start-single-node-app.md`.

## Positioning

Stemly is a **general-purpose math/educational explainer-video generator** — anyone who wants a short animated explanation of a math, science, or otherwise pedagogical concept. Not narrowed to K-12, not narrowed to any board or geography. Indian teachers remain an important *example* user, but the product is not designed around that segment exclusively.

## Audience

**Author** — anyone who uses Stemly to produce an Explainer. Could be a teacher, a tutor, a student making study material, a content creator, a course builder, or a developer demoing the tool. Drives the prompt input and the Storyboard approval.

**Operator** — the person who clones the repo and runs Stemly locally. Often the same person as the Author. May be a more tech-savvy intermediary. Owns the API keys, the machine, and the artifact files.

**Viewer** — downstream video consumer (student, audience). Receives the Explainer MP4 from an Author. Not a user of the Stemly app.

## Output

**Explainer** — a short (30–60s) generated video covering a single learning beat. **16:9 landscape, 1920×1080**. Composed of 3–6 **Scenes** (LLM-chosen count, 10s each), a **Title Card**, and one or more language **Audio Tracks** with matching **Subtitle Tracks**.

**Scene** — one segment of an Explainer. Fixed **10-second** duration. An Explainer holds **3 to 6 Scenes** — the LLM picks the count based on topic depth (shallow = 3, dense = 6). Each Scene owns a single visual **Template**, a **Narration** block, and the 10s window.

**Template** — a deterministic Manim layout (e.g. `triangle_intro`, `bar_comparison`). Chosen by the LLM from a fixed catalog, then rendered by code — not by free-form LLM-generated Manim.

## Input

**Prompt** — the Author's free-text description of the Explainer they want (e.g. "Clear 30-second explanation of the Pythagorean theorem for a high-school learner"). The single required input to Stage 1 of the planning pipeline.

**Example Chip** — one of ~20 curated, clickable prompts on the input screen. Clicking a chip pre-fills the Prompt textarea with a known-good, deterministic-routing-friendly prompt. Author may submit as-is or edit. Replaces the deferred curriculum-picker idea for v1.

**Topic** — informal label for what an Explainer is about. Not a hierarchical entity in v1 — there is no Curriculum tree, no Board/Class/Subject structure. Used in artifact filenames and job metadata only.

## Workflow

**Lesson Plan** — output of LLM **Stage 1**. Cheap text-only artifact containing the **Brief** (audience, learning objective, misconception to avoid for this Topic) and the **Storyboard**. Produced from the Prompt Seed + Prompt Refinement. This is what the Author reviews and approves.

**Brief** — the pedagogy header on a Lesson Plan: target audience, single learning objective, common misconception(s) to defuse. Used to constrain both the Storyboard and the downstream narration.

**Storyboard** — the Scene-by-Scene plan inside a Lesson Plan: for each of the 3–6 Scenes, a one-line beat, the chosen Template, and a draft narration. No labels, no Manim, no render yet. Cheap to regenerate.

**Visual Spec** — output of LLM **Stage 2**. The full machine-readable spec the renderer consumes: Template name, labels, template-specific data (markers, rows, equations, etc.), final narration text, animation recipe. Only produced *after* Approval of the Lesson Plan, so render spend never happens on an un-reviewed plan.

**Approval** — Author's explicit go-ahead on a Lesson Plan. Transitions the job from `lesson_plan` state to `visual_spec` → `rendering`. Without Approval, neither Stage 2 LLM call nor Manim/TTS spend is committed.

**Storyboard Edit** — operations on a Lesson Plan *before* Approval: rewrite a Scene's draft narration in-place (no LLM call), or regen a single Scene with an optional hint (Stage 1 LLM re-picks Template + beat + draft narration for that one Scene). Manual Template swap, scene reordering, and add/delete-scene are out of scope for v1 — the LLM's chosen Scene count is locked the moment Stage 1 returns.

## Languages

**Default Track** — every Explainer ships with one Audio Track + Subtitle Track in **English-IN** (Sarvam `bulbul:v3`, speaker `shubh`). Generated unconditionally.

**Additional Track** — any further language Audio + Subtitle pair, generated on Author request after the Explainer exists. Muxed in as a switchable stream on the same MP4 container. Each Additional Track is a billable action.

## Distribution

**Download** — the only v1 delivery channel. Author downloads the finished Explainer MP4 to their device and re-shares manually (typically over WhatsApp). The product does **not** host a public player, mint share links, or track views in v1. No CDN footprint for student-facing playback. Stemly stores the MP4 only as long as needed for the Author to fetch it (retention TBD).



