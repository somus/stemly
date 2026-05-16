#!/usr/bin/env bash
# Creates one GitHub issue per PRD User Story, with ready-for-agent label.
# Idempotent-ish: skips creation if an issue with the exact title already exists.
set -euo pipefail

REPO="somus/stemly"
LABEL="ready-for-agent"
PRD_URL="https://github.com/${REPO}/blob/main/PRD.md#user-stories"

# Format: "<id>|<title>|<actor>|<feature>|<benefit>"
STORIES=(
  "1|Operator: one-command Docker install|Operator|I want to clone the repo and run \`docker compose up\`|I have a working Stemly stack on \`localhost\` without per-OS install pain"
  "2|Operator: BYO Gemini + Sarvam keys via .env|Operator|I want to provide my own Gemini and Sarvam API keys via \`.env\`|I am in full control of cost and usage"
  "3|Operator: documented host-install path|Operator|I want a documented host-install path (Bun + uv + system deps)|I can run a fast dev loop without Docker when iterating"
  "4|Operator: STEMLY_MAX_PARALLEL_JOBS env|Operator|I want to set \`STEMLY_MAX_PARALLEL_JOBS\`|I can use a beefier machine to run multiple Explainers concurrently when I want to"
  "5|Author: single Prompt textarea on home screen|Author|I want a single Prompt textarea on the home screen|I can describe what I want explained without learning any hierarchy"
  "6|Author: curated Example Chips below textarea|Author|I want a row of curated Example Chips below the textarea|I can prefill a known-good Prompt with one click when I have no idea what to type"
  "7|Author: chip click prefills (does not auto-submit)|Author|I want clicking an Example Chip to populate the textarea (not auto-submit)|I can edit before sending"
  "8|Author: job-status page on submit|Author|I want to submit a Prompt and immediately see a job-status page|I know my request was accepted"
  "9|Author: live job state updates|Author|I want the job page to live-update as the job advances through its states|I always know where I am in the pipeline"
  "10|Author: Lesson Plan review before render|Author|I want to see a Lesson Plan before any rendering happens|I don't pay (in time and API spend) for a video I won't want"
  "11|Author: Brief visible on Lesson Plan screen|Author|I want the Lesson Plan screen to show the Brief (audience, learning objective, misconception)|I can sanity-check the LLM understood my Prompt"
  "12|Author: Scene cards with Template thumbnail + labels + narration|Author|I want each Scene shown as a card with a Template thumbnail, the actual labels overlaid, and the draft narration|I can visualize the output without rendering it"
  "13|Author: edit Scene narration in place|Author|I want to edit a Scene's draft narration in place|I can fix tone, terminology, or pacing without a regen"
  "14|Author: Regen this Scene with optional hint|Author|I want a 'Regen this Scene' button with an optional one-line hint|I can fix one weak Scene without re-rolling the others"
  "15|Author: prominent Approve & Render CTA|Author|I want a prominent 'Approve & Render' button|I commit to render only when I am ready"
  "16|Author: LLM-chosen Scene count (3-6)|Author|I want the Scene count (3-6) to be chosen automatically by the LLM based on topic depth|I don't have to think about pacing"
  "17|Author: fixed 10s per Scene|Author|I want Scenes to be a fixed 10 seconds each|timing is predictable and subtitles always fit"
  "18|Author: 2s Title Card prepended|Author|I want to see a 2-second Title Card prepended to the rendered video|the Explainer opens cleanly"
  "19|Author: 16:9 1920x1080 output|Author|I want the final video in 16:9 1920x1080|it plays full-screen on a projector and scales acceptably on phones"
  "20|Author: English-IN narration by default|Author|I want the final Explainer to ship with English-IN narration by default (Sarvam \`bulbul:v3\`, speaker \`shubh\`)|I don't have to configure TTS"
  "21|Author: per-Scene Sarvam call|Author|I want a per-Scene Sarvam call (not one continuous paragraph)|narration never drifts across Scene boundaries"
  "22|Author: leading + trailing silence per Scene|Author|I want each Scene's narration to sit inside a target spoken window with leading/trailing silence|the audio never starts or ends mid-sentence inside a Scene"
  "23|Author: muxed soft-sub + sidecar .srt|Author|I want soft-sub subtitle tracks muxed into the MP4 plus a sidecar \`.srt\`|VLC and most desktop players can show or hide subtitles, and a separate transcript file exists"
  "24|Author: Add language control on finished Explainer|Author|I want an 'Add language' control on a finished Explainer|I can produce an Additional Track in another Sarvam-supported language without re-rendering the video"
  "25|Author: Additional Tracks muxed as switchable streams|Author|I want Additional Tracks muxed back into the same MP4 as switchable streams|downstream players let the Viewer pick a language"
  "26|Author: Download MP4 button|Author|I want a 'Download MP4' button on a finished Explainer|I can save the file to my device and re-share it via whatever channel I want"
  "27|Author: no public links, no auth, no view tracking|Author|I want no public link generation, no auth-walled student access, and no view tracking|distribution stays under my control and out of the product"
  "28|Author: LLM-vision QA only on borderline Scenes|Author|I want the LLM-vision QA pass to fire only on Scenes whose heuristic QA scores are borderline|the per-Explainer API cost stays low"
  "29|Author: human-readable failure reason|Author|I want a failed Explainer to surface a human-readable reason (render error, vision-QA hard-fail, etc.)|I can decide whether to retry or rephrase"
  "30|Author: Settings shows total artifact disk usage|Author|I want a Settings page that shows total artifact disk usage|I know when to clean up"
  "31|Author: Delete job action|Author|I want a 'Delete job' action per Explainer that removes the SQLite row and the entire artifact folder|I can reclaim disk on my own terms"
  "32|Author: no auto-deletion of anything|Author|I want no auto-deletion of any kind|nothing ever disappears without me asking for it"
  "33|Author: all artifacts persisted|Author|I want my submitted Prompt and the resulting Lesson Plan, Visual Spec, narration, audio, subtitles, and metrics all persisted|I can revisit past Explainers later"
  "34|Operator: SQLite + filesystem persistence|Operator|I want SQLite (Drizzle) as the metadata store and the filesystem for binaries|I don't have to run Postgres or object storage just to use the app"
  "35|Operator: playable demo MP4s on GitHub Releases|Operator|I want the GitHub Releases page to host playable demo MP4s|I can evaluate output quality before installing anything"
  "36|Operator: single Docker image with all deps|Operator|I want a single Docker image with Bun, uv, Manim, LaTeX-minimal, FFmpeg, and ImageMagick all baked in|one \`docker compose up\` is all the install instruction I read"
  "37|Contributor: CONTRIBUTING.md describing Template additions|Contributor|I want a \`CONTRIBUTING.md\` that describes adding a new Template (Python scene file, SVG thumbnail with named slots, slot-label map, at least one golden-set Prompt)|the contribution surface is well-defined"
  "38|Contributor: bun run test:golden gate|Contributor|I want \`bun run test:golden\` to run all 10 golden Prompts end-to-end inside the project's own Docker image and assert expected Templates plus minimum QA scores|I can verify my change didn't regress quality before opening a PR"
  "39|Contributor: GitHub Actions golden-set workflow|Contributor|I want a GitHub Actions workflow that runs the golden set on PR and on merges to main|regressions are caught at the PR layer not after release"
  "40|Contributor: MIT-licensed, no CLA|Contributor|I want MIT-licensed code with no CLA|I can fork, embed, host, or extend the project freely"
)

for entry in "${STORIES[@]}"; do
  IFS='|' read -r id title actor feature benefit <<< "$entry"
  full_title="US-${id}: ${title}"

  # skip if exists
  if gh issue list --repo "$REPO" --search "\"${full_title}\" in:title" --json title --jq '.[].title' | grep -Fxq "$full_title"; then
    echo "skip: $full_title"
    continue
  fi

  body=$(cat <<EOF
> As a/an **${actor}**, ${feature}, so that ${benefit}.

From: [PRD § User Stories #${id}](${PRD_URL})
EOF
)

  gh issue create \
    --repo "$REPO" \
    --title "$full_title" \
    --body "$body" \
    --label "$LABEL" \
    > /dev/null
  echo "created: $full_title"
done
