# Stemly v1 — Product Requirements Document

Status: Draft for v1.0.0
Last updated: 2026-05-16
Companion docs: `CONTEXT.md` (glossary), `docs/adr/0001`–`0004` (architectural decisions)

## Problem Statement

Producing a short animated explainer for a math or STEM concept — the kind of crisp, frame-by-frame motion that 3Blue1Brown-style Manim videos do well — is currently out of reach for the people who could benefit most. A teacher, tutor, study-group student, or course author who wants a 30–60 second visual explanation of, say, the Pythagorean theorem or supply-and-demand has two bad choices: spend hours hand-writing Manim Python plus LaTeX plus narration plus audio, or settle for a generic slide deck. Existing AI video generators either don't produce animated math at all, or produce something that's visually plausible but mathematically incoherent. There is no tool that turns a plain-English Prompt into a reliable, on-topic, voiced explainer in the Manim visual language.

## Solution

Stemly is a **single-process open-source app** an Operator runs locally (`docker compose up`) that turns a free-text Prompt into a 30–60 second, 1920×1080 MP4 Explainer with English-IN narration (Sarvam TTS), muxed soft-sub subtitles, and one or more on-demand Additional language Tracks. The Author submits a Prompt (or clicks an Example Chip to prefill one), reviews a generated Lesson Plan — a Brief plus a 3–6 Scene Storyboard — and approves or tweaks before any expensive render fires. Approval triggers a second LLM pass that produces a full Visual Spec, which deterministic Manim templates render into Scenes, FFmpeg stitches into a final video, heuristic-then-conditional-LLM-vision QA validates, and the Author downloads. No accounts, no hosted service, no payment, no curriculum picker — just a Prompt, a Storyboard, and a video.

## User Stories

1. As an Operator, I want to clone the repo and run `docker compose up`, so that I have a working Stemly stack on `localhost` without per-OS install pain.
2. As an Operator, I want to provide my own Gemini and Sarvam API keys via `.env`, so that I am in full control of cost and usage.
3. As an Operator, I want a documented host-install path (Bun + uv + system deps), so that I can run a fast dev loop without Docker when iterating.
4. As an Operator, I want to set `STEMLY_MAX_PARALLEL_JOBS`, so that I can use a beefier machine to run multiple Explainers concurrently when I want to.
5. As an Author, I want a single Prompt textarea on the home screen, so that I can describe what I want explained without learning any hierarchy.
6. As an Author, I want a row of curated Example Chips below the textarea, so that I can prefill a known-good Prompt with one click when I have no idea what to type.
7. As an Author, I want clicking an Example Chip to populate the textarea (not auto-submit), so that I can edit before sending.
8. As an Author, I want to submit a Prompt and immediately see a job-status page, so that I know my request was accepted.
9. As an Author, I want the job page to live-update as the job advances through `lesson_plan`, `awaiting_approval`, `visual_spec`, `rendering`, `qa`, `tts`, `muxing`, `done`, so that I always know where I am in the pipeline.
10. As an Author, I want to see a Lesson Plan before any rendering happens, so that I don't pay (in time and API spend) for a video I won't want.
11. As an Author, I want the Lesson Plan screen to show the Brief (audience, learning objective, misconception), so that I can sanity-check the LLM understood my Prompt.
12. As an Author, I want each Scene shown as a card with a Template thumbnail, the actual labels overlaid, and the draft narration, so that I can visualize the output without rendering it.
13. As an Author, I want to edit a Scene's draft narration in place, so that I can fix tone, terminology, or pacing without a regen.
14. As an Author, I want a "Regen this Scene" button with an optional one-line hint, so that I can fix one weak Scene without re-rolling the others.
15. As an Author, I want a prominent "Approve & Render" button, so that I commit to render only when I am ready.
16. As an Author, I want the Scene count (3–6) to be chosen automatically by the LLM based on topic depth, so that I don't have to think about pacing.
17. As an Author, I want Scenes to be a fixed 10 seconds each, so that timing is predictable and subtitles always fit.
18. As an Author, I want to see a 2-second Title Card prepended to the rendered video, so that the Explainer opens cleanly.
19. As an Author, I want the final video in 16:9 1920×1080, so that it plays full-screen on a projector and scales acceptably on phones.
20. As an Author, I want the final Explainer to ship with English-IN narration by default (Sarvam `bulbul:v3`, speaker `shubh`), so that I don't have to configure TTS.
21. As an Author, I want a per-Scene Sarvam call (not one continuous paragraph), so that narration never drifts across Scene boundaries.
22. As an Author, I want each Scene's narration to sit inside a target spoken window with leading/trailing silence, so that the audio never starts or ends mid-sentence inside a Scene.
23. As an Author, I want soft-sub subtitle tracks muxed into the MP4 plus a sidecar `.srt`, so that VLC and most desktop players can show or hide subtitles, and that a separate transcript file exists.
24. As an Author, I want an "Add language" control on a finished Explainer, so that I can produce an Additional Track in another Sarvam-supported language without re-rendering the video.
25. As an Author, I want Additional Tracks muxed back into the same MP4 as switchable streams, so that downstream players let the Viewer pick a language.
26. As an Author, I want a "Download MP4" button on a finished Explainer, so that I can save the file to my device and re-share it via whatever channel I want.
27. As an Author, I want no public link generation, no auth-walled student access, and no view tracking, so that distribution stays under my control and out of the product.
28. As an Author, I want the LLM-vision QA pass to fire only on Scenes whose heuristic QA scores are borderline, so that the per-Explainer API cost stays low.
29. As an Author, I want a failed Explainer to surface a human-readable reason (render error, vision-QA hard-fail, etc.), so that I can decide whether to retry or rephrase.
30. As an Author, I want a Settings page that shows total artifact disk usage, so that I know when to clean up.
31. As an Author, I want a "Delete job" action per Explainer that removes the SQLite row and the entire artifact folder, so that I can reclaim disk on my own terms.
32. As an Author, I want no auto-deletion of any kind, so that nothing ever disappears without me asking for it.
33. As an Author, I want my submitted Prompt and the resulting Lesson Plan, Visual Spec, narration, audio, subtitles, and metrics all persisted, so that I can revisit past Explainers later.
34. As an Operator, I want SQLite (Drizzle) as the metadata store and the filesystem for binaries, so that I don't have to run Postgres or object storage just to use the app.
35. As an Operator, I want the GitHub Releases page to host playable demo MP4s, so that I can evaluate output quality before installing anything.
36. As an Operator, I want a single Docker image with Bun, uv, Manim, LaTeX-minimal, FFmpeg, and ImageMagick all baked in, so that one `docker compose up` is all the install instruction I read.
37. As a Contributor, I want a `CONTRIBUTING.md` that describes adding a new Template (a Python scene file, an SVG thumbnail with named slots, a slot→label map, and at least one golden-set Prompt), so that the contribution surface is well-defined.
38. As a Contributor, I want `bun run test:golden` to run all 10 golden Prompts end-to-end inside the project's own Docker image and assert expected Templates plus minimum QA scores, so that I can verify my change didn't regress quality before opening a PR.
39. As a Contributor, I want a GitHub Actions workflow that runs the golden set on PR and on merges to main, so that regressions are caught at the PR layer not after release.
40. As a Contributor, I want MIT-licensed code with no CLA, so that I can fork, embed, host, or extend the project freely.

## Implementation Decisions

### Runtime and stack
- Single TanStack Start app on **Bun**, single process, single port. UI, server functions, Manim/FFmpeg/Sarvam orchestration all in-process. (ADR-0001.)
- TanStack Router for routes; TanStack Query against TanStack Start server functions for client-side data; Tailwind + shadcn/ui for the UI. Vite under the hood.
- Server functions are thin orchestrators that delegate domain work to `src/lib/`.

### Planning pipeline
- Two LLM stages with an Approval gate between them. (ADR-0002.)
  - **Stage 1 (Lesson Plan):** one Gemini call. Input: Prompt + optional Prompt Refinement. Output: Brief (audience, learning objective, misconception) + Storyboard (3–6 Scenes: beat, Template, draft narration).
  - **Approval gate:** Author may edit Scene narration in place (no LLM call) or regen a single Scene with an optional hint (Stage 1 re-runs for that Scene only). Job state `lesson_plan` → `awaiting_approval` → on Approve → `visual_spec`.
  - **Stage 2 (Visual Spec):** one Gemini call against the approved Lesson Plan. Output: full machine-readable Visual Spec (Template labels, template-specific data, finalized narration, animation recipe). Scene count and Template choices are locked by Stage 1 and not allowed to change.
- Deterministic Topic→Template routing (current experiment behavior for, e.g., Pythagorean) moves from post-processing into Stage 1 constraints. (ADR-0004.)

### Input
- Free-text Prompt only. No Curriculum tree, no Board/Class/Subject hierarchy, no Topic IDs in v1. (ADR-0004.)
- ~20 hand-curated Example Chips ship as data; clicking prefills the textarea.
- Deterministic routing keys off normalized Prompt text (keyword/regex).

### Output contract
- Each Explainer: 16:9, 1920×1080, MP4 (H.264 + AAC).
- 2-second Title Card prepended.
- 3–6 Scenes × 10s each. Total lesson duration 30–60s; with Title Card 32–62s.
- Per-Scene Sarvam TTS, never full-paragraph. Each Scene gets leading silence + target spoken window + trailing silence.
- One Default Track (English-IN, `bulbul:v3`, `shubh`, pace 1.05) on every Explainer.
- Additional Tracks generated on Author demand. Each Additional Track adds one `aac` audio stream + one `mov_text` subtitle stream to the same MP4. Sidecar `.srt` per language also written.

### LLM provider
- Gemini only, hard-coded in v1. Default model `gemini-3-flash-preview`, swappable via `GEMINI_MODEL` env. No abstraction over alternate providers in v1.

### QA
- Heuristic frame metrics run first on every Explainer (current experiment QA: content/center/main coverage, edge touch, sparse/tiny detection).
- Conditional Gemini-vision second pass: only Scenes with borderline-but-not-failing heuristic scores escalate. Vision verdict: `pass | repair | hard_fail` plus a one-line reason. (ADR-0003.)
- Hard heuristic failures skip vision and go straight to scene-level repair.
- Scene-level repair attempted once per Scene per failure reason; further failure → job `failed` with surfaced reason.

### Persistence
- SQLite (Drizzle) at `stemly.db`. Schema includes:
  - `jobs(id, prompt, status, brief_json, storyboard_json, visual_spec_json, metrics_json, error, created_at, updated_at)`
  - `scenes(job_id, idx, template, status, regen_count)`
  - `audio_tracks(job_id, language, audio_path, subtitle_path, duration_sec, created_at)`
- Artifacts on disk at `artifacts/<job_id>/`. Filenames stable: `lesson_plan.json`, `visual_spec.json`, `scene_<idx>.mp4`, `voiceover.<lang>.mp3`, `subtitles.<lang>.srt`, `contact_sheet.jpg`, `final.mp4`.

### Concurrency
- In-process job queue. `STEMLY_MAX_PARALLEL_JOBS` env, default `1`. Per-Scene parallelism within a single job is preserved from the experiment.

### Job state machine
States: `queued`, `lesson_plan`, `awaiting_approval`, `visual_spec`, `rendering`, `qa`, `tts`, `muxing`, `done`, `failed`. Transitions are pure functions in `jobs/state.ts`; the queue/orchestrator dispatches side effects against the transition output.

### Storyboard preview thumbnails
- One hand-authored SVG per Template (~22) with named slots (e.g. `<text data-slot="leg_a">`).
- A React thumbnail component overlays Stage 1 labels into the slots via SVG `<text>` swap. Zero render cost at the Storyboard step.

### Distribution
- Download-only. No hosted player, no public links, no view analytics, no auth. The Operator's machine is the only place the MP4 lives until the Author exports it.

### Install
- Docker primary: `docker/Dockerfile` and `docker/compose.yml`. Base image bakes Bun + uv + Manim + LaTeX (`texlive-latex-base` + `texlive-fonts-recommended` + `dvisvgm`) + FFmpeg + ImageMagick. Target image size ≤ 2 GB.
- Host install documented as alternative for hackers wanting a fast dev loop.

### Retention
- Manual only. Settings page shows aggregate artifact disk usage and per-job delete buttons. No TTL, no auto-prune.

### License
- MIT. No CLA.

## Testing Decisions

### What makes a good test
Test external behavior, not implementation. A good test takes a documented input, asserts a documented output, and survives an internal refactor that doesn't change the contract. Avoid mocking what we're testing; only mock the outside-world boundary (Gemini API, Sarvam API, Manim subprocess) when its presence would make the test slow or flaky.

### Modules under test in v1
- **`spec/schema.ts` (Zod validators).** Pure functions. Test: valid LessonPlan / Storyboard / VisualSpec / NarrationManifest fixtures pass; structurally-invalid fixtures fail with the right error path; edge cases for Scene-count bounds (3 and 6 both pass, 2 and 7 both fail), Template allowlist enforcement, label-key shape, narration max length.
- **`qa/heuristic.ts` (frame metrics → warnings).** Pure functions over precomputed pixel data. Test: known-good frames return no warnings; synthetic frames near each threshold return the expected `borderline` flag; frames over hard-fail thresholds return the right warning code. Fixtures stored as small PNGs or as serialized metric arrays under `tests/fixtures/qa/`.
- **`jobs/state.ts` (state-machine transitions).** Pure functions. Test: every valid state + event pair yields the documented next state; invalid event for a state throws; terminal states (`done`, `failed`) reject further events; `awaiting_approval` only advances on an explicit Approve event.
- **`tts/timing.ts` (narration + window → padding plan).** Pure functions. Test: a given narration char count plus a 10s target Scene window yields the documented `(front_pad, spoken_window, back_pad)` triple; over-long narration triggers the expand/shorten branch with the right target char budget; under-short narration pads correctly without exceeding the 10s window.

### Prior art
The experiment under `experiment/` has no automated test suite. The closest prior art is `experiment/src/smoke-spec-batch.ts`, which runs a batch of prompts end-to-end and reports per-prompt outcomes — that script is the conceptual ancestor of the **golden regression set** described below (see Out of Scope for its test-suite status).

### Conventions
- Test runner: **Bun's built-in test runner** (`bun test`). Test files colocated as `*.test.ts` next to the module under test.
- Fixtures live in `tests/fixtures/<module>/`.
- External-API calls are never made by unit tests; the four modules above are deliberately chosen so that no module-under-test touches Gemini, Sarvam, FFmpeg, or Manim.

## Out of Scope

- **Hosted SaaS.** No production deployment, no multi-tenant mode, no managed offering.
- **Authentication, authorization, billing, multi-user accounts.** Not in v1.
- **Curriculum tree / Board / Class / Subject hierarchy.** Explicitly deferred; see ADR-0004.
- **Aspect ratios other than 16:9.** No 9:16 portrait, no square. Templates aren't laid out for them.
- **Scene count outside 3–6.** No 1-scene shorts, no 10-scene long-form, no Author-overridable count.
- **Manual Template swap, scene reorder, scene add/delete in the Storyboard editor.**
- **Hosted video player, public share links, view tracking, embed codes.**
- **LLM providers other than Gemini.** No Anthropic/OpenAI/OpenRouter adapter; no provider abstraction layer.
- **Pedagogical-correctness QA pass.** LLM-vision QA in v1 judges readability and visual-fit only, not factual correctness of the explanation.
- **End-to-end integration tests as a unit-test concern.** Full-pipeline coverage is handled by the golden regression set (Phase 8 of the build plan), which runs inside the Docker image on CI — it lives outside `bun test`.
- **Mobile or desktop wrapper.** Browser-only UI.
- **Auto-deletion of artifacts.** Always manual.

## Further Notes

- Existing prototype code lives at `experiment/` (frozen, read-only reference). Phase 1 of the build plan ports its logic into the real `src/lib/` modules listed above; subsequent phases layer the two-stage planning pipeline, job runner, UI, soft-sub muxing, conditional LLM-vision QA, and the golden CI gate on top. The full phased plan is captured in conversation history and will be turned into milestone issues once a GitHub repo is initialized.
- This PRD was not published to a project issue tracker because the project is not yet a git repository and no tracker is configured. If/when a GitHub repo is initialized, the User Stories above should be triaged into individual issues against the milestones in the build plan, and `ready-for-agent` (or the project's equivalent triage label) applied to each.
- The 22-Template catalog from the experiment carries over unchanged into v1; per-Template SVG thumbnail authoring is the largest non-code task in Phase 5.
- Bun is a deliberate, somewhat-experimental runtime choice for a Manim-spawning app — see ADR-0001 for the trade-off and the fall-back plan to Node if `Bun.spawn` proves unreliable around the FFmpeg/Manim subprocess surface.
