# Stemly — Experiment Archive (formerly "Eduvid")

Frozen prototype that proved feasibility of prompt → Manim explainer video. All v1 product work happens in the **repo root** (see `../CONTEXT.md` + `../docs/adr/`); this folder exists only for historical reference and as a working copy of the smoke pipeline.

## What's in here

- `src/smoke-pythagorean-spec.ts` — primary structured-spec video pipeline.
- `src/smoke-spec-batch.ts` — batch runner for multi-topic regression tests.
- `src/sarvam-tts-test.ts` — Sarvam TTS + subtitle + title-card + mux smoke path.
- `src/analyze-manimbench.ts` — ManimBench research script.
- `src/smoke-pythagorean.ts` — earlier free-form Manim generation attempt (superseded).
- `docs/project-status.md` — full experiment status snapshot at 2026-05-16.
- `docs/research/` — ManimBench analysis + benchmark prompts.
- `artifacts/` — generated MP4s, contact sheets, specs, logs.
- `pyproject.toml` / `uv.lock` — Python + Manim deps for the smoke scripts.
- `package.json` / `tsconfig.json` — Node + tsx deps for the smoke scripts.

## Running the smoke scripts

API keys live in `../.env` (root). From this folder:

```bash
cd /Users/somu/Code/eduvid/experiment
npm install
uv sync
VIDEO_PROMPT='Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.' npm run smoke:pythagorean:spec
npm run test:sarvam-tts
```

## Do not extend

New work belongs in the root `src/lib/`, `app/`, `python/templates/` tree per the v1 build plan. Treat everything here as read-only reference for porting decisions into the real codebase.
