# Stemly

> Prompt → animated STEM explainer video. Open-source, run-locally, Manim under the hood.

Stemly turns a free-text prompt into a 30–60s, 1920×1080 MP4 explainer with English-IN narration (Sarvam TTS) and switchable subtitle / audio tracks. The Author reviews a Lesson Plan before any expensive render fires, then approves and downloads the final MP4. No accounts, no hosted service, no payment — just `docker compose up` and a Gemini + Sarvam API key.

**Status:** v1 in active build. Frozen prototype that proved feasibility lives under `experiment/`.

## Reading order

1. [`CONTEXT.md`](./CONTEXT.md) — canonical domain glossary. Read this first.
2. [`PRD.md`](./PRD.md) — v1 product requirements (40 user stories + scope).
3. [`docs/adr/`](./docs/adr/) — architectural decisions:
   - `0001` — TanStack Start on Bun as the single runtime surface
   - `0002` — Two-stage LLM planning pipeline with Approval gate
   - `0003` — Conditional LLM-vision QA as second-pass quality gate
   - `0004` — Free-text Prompt with Example Chips (no curriculum picker in v1)
4. [`experiment/README.md`](./experiment/README.md) — archived prototype, read-only reference.

## Install

Not yet — v1 is being built. The frozen prototype runs from `experiment/`; see [`experiment/README.md`](./experiment/README.md).

## License

MIT.
