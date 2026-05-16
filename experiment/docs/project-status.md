# Eduvid Project Status

Last updated: 2026-05-16

## Goal

Build a prompt-to-animated-video app for short educational explainers. The intended product flow is:

1. User enters a topic or lesson prompt.
2. The system creates a visual storyboard.
3. The system renders a Manim animation.
4. The system adds narration and subtitles.
5. The final video supports switchable audio streams for multiple languages.

The current prototype focuses on the hard middle layer: reliably turning a prompt into a Manim video with stable layout, measurable quality checks, and a first Sarvam text-to-speech path. The frontend and production job system are intentionally not implemented yet.

## Current Direction

We started with free-form LLM-generated Manim code, but it produced richer animations at the cost of frequent layout and render failures. The current direction is a hybrid system:

- LLM generates a structured scene specification.
- TypeScript validates and normalizes the spec.
- Deterministic Manim templates render the animation.
- Visual QA checks the output.
- Repair is limited to failed scenes or scenes flagged by QA.

This gives up some creative freedom, but it is much more reliable and faster. The next quality step is to expand the deterministic template layer so videos can become richer without returning to fragile raw code generation.

## Implemented Prototype

Main files:

- `src/smoke-pythagorean-spec.ts`: primary structured-spec video pipeline.
- `src/smoke-spec-batch.ts`: batch runner for multi-topic regression tests.
- `src/sarvam-tts-test.ts`: Sarvam TTS, subtitle, title-card, and audio mux smoke path.
- `src/analyze-manimbench.ts`: research script for ManimBench analysis.
- `docs/research/manimbench-analysis.md`: dataset-derived Manim pattern notes.

Current npm scripts:

```bash
npm run smoke:pythagorean:spec
npm run smoke:spec:batch
npm run test:sarvam-tts
npm run research:manimbench
npm run typecheck
```

The main smoke script accepts:

```bash
VIDEO_PROMPT='Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.' npm run smoke:pythagorean:spec
```

The current Sarvam TTS smoke script accepts:

```bash
npm run test:sarvam-tts
```

It reads the latest artifact with `scene_spec.json` unless `ARTIFACT_DIR` is set.

## Current Pipeline

The current pipeline is:

1. Load `.env`.
2. Send one structured JSON request to Gemini.
3. Validate the response into exactly 3 scenes.
4. Apply deterministic routing for obvious topic/template matches.
5. Generate Manim scene source files from deterministic templates.
6. Render the 3 scenes in parallel with `uv run manim -ql`.
7. Repair failed scene renders once, if needed.
8. Stitch scene MP4s with FFmpeg.
9. Generate a contact sheet.
10. Run visual QA over sampled frames.
11. Repair QA-flagged scenes once, if needed.
12. Save metrics, specs, logs, contact sheet, and final silent video under `artifacts/`.

The current audio pipeline, implemented in `src/sarvam-tts-test.ts`, then:

1. Reads `scene_spec.json`.
2. Optionally expands each scene narration to fit a target spoken window.
3. Generates Sarvam TTS per scene, not as one continuous paragraph.
4. Pads each scene audio chunk with silence at the front and back.
5. Concatenates scene audio chunks.
6. Adds matching silence for a title card.
7. Generates a short Manim title card.
8. Prepends the title card to the video.
9. Muxes video and audio with FFmpeg.
10. Writes `.srt`, `narration_manifest.json`, and `sarvam_tts_metrics.*.json`.

Current default model:

```text
gemini-3-flash-preview
```

The code also supports:

```bash
GEMINI_MODEL=...
GEMINI_THINKING_LEVEL=low|medium|high
```

The current default thinking level is `low`.

Current Sarvam defaults:

```text
SARVAM_TTS_MODEL=bulbul:v3
SARVAM_TARGET_LANGUAGE_CODE=en-IN
SARVAM_TTS_SPEAKER=shubh
SARVAM_TTS_PACE=1.05
SARVAM_TTS_MODE=scene
TITLE_CARD_SEC=2
SARVAM_SCENE_PAD_FRONT_SEC=1
SARVAM_SCENE_PAD_BACK_SEC=1
```

The old full-paragraph TTS behavior is still available with:

```bash
SARVAM_TTS_MODE=full npm run test:sarvam-tts
```

## Template Coverage

The deterministic renderer currently supports these scene templates:

- `concept_intro`
- `process_flow`
- `compare_layout`
- `cause_effect`
- `part_to_whole`
- `graph_explainer`
- `moving_dot_graph`
- `equation_transform`
- `number_line_tracker`
- `angle_geometry`
- `table_matrix`
- `stepwise_proof`
- `timeline`
- `bar_comparison`
- `layered_diagram`
- `network_map`
- `cycle_loop`
- `force_vector`
- `supply_demand_graph`
- `triangle_intro`
- `area_squares`
- `equation_summary`

The renderer also supports animation recipes such as reveal, trace, proof build, table reveal, bar growth, network tracing, curve sweep, cycle tracing, equation emphasis, and equation transform.

## Prompt And Routing Work Done

The spec prompt now asks the LLM to choose from an explicit template catalog instead of writing arbitrary Manim code. It includes routing guidance for:

- Pythagorean theorem
- proofs and derivations
- number lines and negative numbers
- angles and geometry
- tables and classifications
- timelines
- bar comparisons
- layered diagrams
- networks and ecosystems
- supply and demand
- force and motion
- cycles and loops

The TypeScript layer also applies deterministic routing after the model responds. For example, a Pythagorean prompt is forced into:

1. `triangle_intro`
2. `area_squares`
3. `equation_summary`

This protects the pipeline from plausible but visually weak model choices.

## Reliability Work Done

Implemented reliability mechanisms:

- Strict 3-scene normalization.
- Fixed scene ids and class names.
- Template allowlist.
- Animation recipe allowlist.
- Compact label normalization.
- Formula sanitization.
- Template-specific data seeding.
- Parallel scene rendering.
- Scene-level render repair.
- Visual QA repair.
- Contact sheet generation.
- Batch reporting.
- Expected-template checks in batch runs.

Visual QA currently checks sampled frames for:

- content coverage
- center content coverage
- main content coverage
- edge touching
- center edge touching
- sparse frames
- tiny frames

Known layout fixes already made:

- Larger and darker subtitle background.
- Better right-side callout layout for number lines.
- Safer layered diagram labels.
- Safer part-to-whole layout for four items.
- Avoided fragile `TransformMatchingTex` in equation transforms.
- Better conclusion visibility in stepwise proofs.
- Arrow helpers to reduce arrows crossing through objects.

Known audio/timing fixes already made:

- Avoided one continuous TTS paragraph because it drifted across scene boundaries.
- Generate TTS per scene so each scene owns its narration.
- Keep Sarvam at a normal pace instead of slowing down audio globally.
- Target a middle speech window inside each scene rather than filling the whole scene with speech.
- Current 10-second scenes use 1 second of leading silence, a target 8-second spoken window, and trailing silence.
- Subtitles are timed to the spoken window, not the whole scene duration.
- A 2-second title card is prepended to the final audio/video output.

## Research Done

We reviewed and incorporated ideas from:

- Hermes Manim video skill prompt as the high-quality prompt baseline.
- Mathify-style Manim agent prompting.
- Eduly-style lesson/video generation direction.
- Manim community examples and docs.
- ManimBench-v1 dataset.

The ManimBench analysis produced local artifacts:

- `docs/research/manimbench-analysis.md`
- `docs/research/manimbench-benchmark-prompts.json`

Useful dataset-derived findings:

- Common stable primitives are `Text`, `VGroup`, `Dot`, `Circle`, `Square`, `Tex`, `MathTex`, `Axes`, `Table`, `Angle`, and `NumberLine`.
- Common animation primitives are `Create`, `FadeIn`, `FadeOut`, `Transform`, `Write`, `ReplacementTransform`, `MoveAlongPath`, `GrowArrow`, and `Indicate`.
- Useful template candidates include graph plotting, moving-dot graphs, equation transforms, tables/matrices, angle geometry, number-line trackers, and network graphs.

## Latest Verification

TypeScript verification:

```bash
npm run typecheck
```

Status: passed.

Latest Pythagorean smoke test:

```bash
VIDEO_PROMPT='Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.' npm run smoke:pythagorean:spec
```

Output:

- Final video: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/final_silent.mp4`
- Contact sheet: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/contact_sheet.jpg`
- Duration: 30 seconds
- Total generation time: 11.10 seconds
- Spec time: 4.83 seconds
- Parallel render time: 5.30 seconds
- Stitch time: 0.33 seconds
- Visual QA time: 0.50 seconds
- QA warnings: none
- Render repair: not needed
- QA repair: not needed

Latest successful Pythagorean templates:

- `triangle_intro`
- `area_squares`
- `equation_summary`

Latest Sarvam TTS smoke test:

```bash
npm run test:sarvam-tts
```

Output:

- Final video with audio: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/final_with_audio.en-IN.mp4`
- Voiceover audio: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/voiceover.en-IN.mp3`
- Subtitles: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/subtitles.en-IN.srt`
- Narration manifest: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/narration_manifest.json`
- TTS metrics: `/Users/somu/Code/eduvid/artifacts/spec-create-a-clear-30-second-manim-explanation-of-th-2026-05-15T12-32-46-670Z/sarvam_tts_metrics.en-IN.json`
- Final duration: 32 seconds
- Title card duration: 2 seconds
- Lesson duration after title card: 30 seconds
- Streams: `h264` video and `aac` audio
- TTS time: 11.87 seconds
- Total TTS/title/mux time: 18.13 seconds
- Sarvam model: `bulbul:v3`
- Speaker: `shubh`
- Language: `en-IN`
- Pace: `1.05`
- Mode: `scene`

Latest scene audio timing:

| Scene | Window | Subtitle Window | Raw Speech | Target Speech | Notes |
| --- | --- | --- | ---: | ---: | --- |
| `scene_001` | 2-12s | 3-11s | 6.384s | 8s | 1s leading silence plus trailing pad |
| `scene_002` | 12-22s | 13-21s | 6.648s | 8s | 1s leading silence plus trailing pad |
| `scene_003` | 22-32s | 23-31s | 7.848s | 8s | 1s leading silence plus trailing pad |

The latest sync check transcribed each 10-second scene window and confirmed:

- each scene contains only its own narration,
- no scene starts mid-sentence,
- no scene ends mid-sentence.

Recent broad batch verification:

- Artifact: `/Users/somu/Code/eduvid/artifacts/spec-batch-2026-05-15T12-07-23-186Z`
- Report: `/Users/somu/Code/eduvid/artifacts/spec-batch-2026-05-15T12-07-23-186Z/batch-report.md`
- Tested topics included supply/demand, table comparison, and Earth layers.
- All listed examples passed with no visual QA warnings.

## Current Product Gaps

The prototype is not yet a product. Missing major pieces:

- No frontend.
- No job queue.
- No persistent database.
- No user accounts.
- No uploaded assets.
- Text-to-speech exists only as a smoke-test script, not a production module.
- Audio/subtitle muxing exists only for a single language in the smoke path.
- No switchable multi-language audio streams.
- No production render worker isolation.
- No cost tracking per video.
- No hosted API.
- No retry budget or failure dashboard.
- No user-facing editor for storyboard/spec repair.

## Quality Gaps

Current videos are reliable but can still feel simple. Remaining quality problems:

- Some topics need richer domain-specific templates.
- The system needs more visual density without overlap.
- Template layouts are still mostly hand-authored.
- The LLM does not yet produce a strong pedagogical plan separate from visual spec.
- A real `.srt` file is generated in the Sarvam smoke path, but subtitle muxing as a selectable track is not implemented yet.
- No objective semantic quality scoring.
- QA checks layout, but not whether the explanation is educationally correct.
- TTS timing is currently heuristic: narration is expanded to a character budget and then measured after generation.

## Recommended Next Steps

### 1. Split The Pipeline Into Production Modules

Move the prototype out of one large smoke script:

- `src/llm/spec-generator.ts`
- `src/spec/schema.ts`
- `src/spec/validate.ts`
- `src/render/manim.ts`
- `src/render/templates/*`
- `src/qa/visual-qa.ts`
- `src/video/ffmpeg.ts`
- `src/jobs/*`

This should happen before adding frontend or TTS, otherwise the smoke script will become hard to maintain.

### 2. Add A Proper Spec Schema

Use a real schema layer such as Zod or TypeBox for:

- scene specs
- template-specific data
- narration manifests
- audio manifests
- render metrics
- QA reports

The current TypeScript normalization is useful, but production needs explicit schema errors and migration-friendly contracts.

### 3. Add A Lesson Planning Stage

Introduce a planning stage before visual spec:

1. Brief: audience, learning objective, misconception to avoid.
2. Storyboard: 3 scenes, each with one learning beat.
3. Visual contract: template, visual objects, layout constraints.
4. Narration manifest: exact spoken text and subtitle text.

The renderer should consume the visual contract, not unconstrained prose.

### 4. Integrate TTS And Subtitle Tracks

Promote the current Sarvam smoke path into the production pipeline:

- Keep scene-level TTS generation as the default, not full-video paragraph TTS.
- Generate English narration by default.
- Generate additional language tracks only on demand.
- Store per-language audio files.
- Mux switchable audio streams with FFmpeg.
- Generate `.srt` or `.vtt` subtitle tracks from the narration manifest.
- Add subtitle muxing as selectable subtitle tracks, not only sidecar `.srt`.
- Add a duration-fit loop: generate narration, measure real audio duration, shorten or expand only the scenes that miss their target window.

For 30-second videos, the TTS path can run partly in parallel with scene rendering once the narration manifest is finalized.

### 5. Add A Worker Queue

For a VPS deployment, use an explicit render queue:

- API process receives requests.
- Worker process runs LLM, Manim, FFmpeg, QA, and TTS.
- Jobs have states: queued, planning, rendering, stitching, qa, tts, done, failed.
- Each job writes artifacts to a stable directory or object storage.

This prevents Manim/FFmpeg jobs from blocking the web server.

### 6. Expand Template Library

Highest-value template additions:

- coordinate graph with labeled points
- function transformation
- fraction/ratio visualizer
- geometry proof layout
- algebra balance scale
- probability tree
- chemistry particle model
- biology cell diagram
- map/flow diagram
- timeline with branching
- richer comparison grid

Each new template should include:

- deterministic layout
- compact data schema
- at least one benchmark prompt
- visual QA fixtures
- successful contact sheet

### 7. Improve QA

Add QA checks for:

- text overlap via bounding boxes
- arrow overlap with nodes
- minimum readable text size
- subtitle occlusion
- scene duration drift
- blank/near-blank frames
- color contrast
- final video duration tolerance

Then add optional LLM visual review using contact sheets as a second-pass quality judge.

### 8. Add Golden Regression Set

Keep a small curated set of prompts that must pass before changes are accepted:

- Pythagorean theorem
- negative integers
- complementary angles
- solids/liquids/gases table
- Earth layers
- ecosystem food web
- supply and demand
- odd numbers proof
- water cycle
- renewable energy bar comparison

Store expected templates and minimum QA thresholds for each.

### 9. Build The Minimal Frontend

After the backend module split:

- Prompt input.
- Audience/grade selector.
- Duration selector, capped at 30-60 seconds.
- Language selector.
- Job progress timeline.
- Video preview.
- Download links for video, subtitles, and audio tracks.
- Optional advanced panel showing scene spec and contact sheet.

### 10. Production Hardening

Before deploying:

- Containerize Python, Manim, LaTeX, ImageMagick, FFmpeg, and Node.
- Limit render concurrency.
- Add job timeouts.
- Add artifact cleanup policy.
- Add structured logs.
- Add per-step cost and timing metrics.
- Add model/provider fallback.
- Add API key validation.
- Add prompt abuse limits.
- Add provider-specific rate-limit handling for Gemini and Sarvam.
- Add audio/video/subtitle sync validation to CI smoke tests.

## Near-Term Build Order

Recommended order from here:

1. Refactor the smoke script into modules without changing behavior.
2. Add Zod schema validation.
3. Add narration manifest as a first-class output.
4. Promote the Sarvam TTS smoke path into a production module.
5. Add FFmpeg muxing for switchable audio plus `.srt`/`.vtt` subtitle tracks.
6. Add a simple job runner.
7. Add a small frontend around the job runner.
8. Expand templates and golden regression prompts.
9. Add stronger visual, audio, subtitle, and semantic QA.
10. Deploy to the VPS with controlled worker concurrency.

## Current Assessment

The core feasibility has been proven:

- A prompt can produce a valid 30-second Manim video.
- The generation path can complete well under one minute.
- The latest Pythagorean test completed in about 11 seconds locally.
- The latest Sarvam scene-locked TTS plus title-card mux completed in about 18 seconds locally.
- Deterministic templates solved many render and layout failures.
- Scene-level TTS solved the main audio/subtitle drift problem from full-paragraph narration.
- Batch testing gives a practical way to keep improving quality.

The next challenge is not raw rendering speed. It is building enough deterministic visual vocabulary and QA coverage so the product works across many educational topics without becoming bland or brittle.
