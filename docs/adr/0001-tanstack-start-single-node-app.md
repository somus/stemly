# 0001 — TanStack Start on Bun as the single runtime surface

Date: 2026-05-16
Status: Accepted

## Context

Stemly ships as a pure OSS, run-locally tool (see `CONTEXT.md`). The Teacher-facing UX requires a Storyboard review/approval step plus per-Scene regeneration — a CLI alone is too hostile for the intended end-user. At the same time, the project must remain trivial for an Operator to clone and run; multi-service orchestration (separate Node API + Python worker + Redis) adds significant README friction for a project that may often be run on a single laptop.

We also need to invoke `uv run manim`, FFmpeg, and remote APIs (Gemini, Sarvam) from the server side, so a "pure SPA" with no server runtime isn't viable.

## Decision

Build the application as a **single TanStack Start app** running on **Bun**.

- **Bun** as the JS runtime + package manager + test runner. Single binary, native TS, fast cold start.
- TanStack Router for file-based routing and type-safe navigation.
- TanStack Start server functions for the API surface (spec generation, render, TTS, mux, job status).
- Server functions spawn Manim and FFmpeg as child processes; Sarvam/Gemini called as HTTP fetches in-process.
- TanStack Query for client-side data fetching against those server functions.
- Vite under the hood for the dev loop.
- SQLite (via Drizzle) for job metadata; filesystem for artifacts.

One `docker compose up` (or `bun run dev` on host) gives the Operator the whole stack on `localhost`.

## Alternatives considered

- **Next.js single app** — the obvious default. Equivalent fit functionally. Rejected because the project owner explicitly chose TanStack Start; the TanStack Router/Query stack also gives a more cohesive type-safe data layer for the Storyboard editor with less RSC ceremony for what is fundamentally a client-driven editor UI.
- **Node runtime** — the safer default for TanStack Start. Rejected in favor of Bun for cold-start speed, native TS, single-binary install, and a smaller Docker image. Trade-off acknowledged below.
- **Node API + Python worker (separate services)** — closer to a "real" production architecture but multiplies setup steps for an OSS run-locally project. Deferred until/unless the project sprouts a hosted demo.
- **CLI-first, web UI optional** — conflicts with the Storyboard-approval UX, which is interactive by nature.

## Consequences

- The Operator can run the whole product with one process and one port.
- Long-running Manim/FFmpeg jobs run inside the Node server process; we must manage concurrency and timeouts in-app (no external queue). Acceptable at the run-locally scale.
- TanStack Start is younger than Next.js; some patterns (auth helpers, deploy adapters) are less battle-tested. Acceptable because we don't need auth or production deploy in v1.
- **Bun** is younger and rougher than Node for some Node-API edge cases (especially `child_process` flags, some streams behavior). The Manim/FFmpeg spawning code must be exercised on both Bun and Linux containers as part of smoke tests. If we hit a Bun-specific blocker we accept that we may have to back out to Node, which is straightforward for this codebase.
- If the project later sprouts a hosted demo or multi-tenant mode, we'll likely revisit by extracting render work into a dedicated worker process — this ADR does not bind that future decision.
