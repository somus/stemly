import "dotenv/config";

import { spawn } from "node:child_process";
import { cpus } from "node:os";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

type ChatMessage = {
  role: "system" | "user";
  content: string;
};

type PlanScene = {
  id: string;
  class_name: string;
  title: string;
  learning_goal: string;
  visual_pattern: string;
  visual_elements: string[];
  visual_plan: string;
  narration: string;
  duration_sec: number;
};

type CombinedPlan = {
  brief: Record<string, unknown>;
  storyboard: {
    scenes: PlanScene[];
  };
  visual_contract: Record<string, unknown>;
  narration_manifest: Record<string, unknown>;
};

type SceneCode = {
  class_name: string;
  code: string;
};

type CommandResult = {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  timedOut: boolean;
};

type StepMetric = {
  name: string;
  elapsed_ms: number;
};

type RenderResult = {
  scene_id: string;
  class_name: string;
  command: string;
  elapsed_ms: number;
  source_path: string;
  output_path?: string;
  frame_check?: FrameCheckResult;
  duration_sec?: number;
  target_duration_sec?: number;
  padded_by_sec?: number;
  attempts?: number;
  repaired?: boolean;
  success: boolean;
  error?: string;
  stderr_tail?: string;
};

type FrameCheckResult = {
  command: string;
  success: boolean;
  checked_frames: number;
  failures: string[];
  quality?: {
    avg_center_foreground_ratio: number;
    max_center_foreground_ratio: number;
    avg_center_contrast: number;
    active_frame_ratio: number;
  };
  error?: string;
};

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const CEREBRAS_API_URL = "https://api.cerebras.ai/v1/chat/completions";
const GEMINI_API_URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "deepseek/deepseek-v4-flash";
const DEFAULT_CEREBRAS_MODEL = "gpt-oss-120b";
const DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview";
const SCENE_COUNT = 3;
const TARGET_VIDEO_SECONDS = 30;
const MAX_REPAIR_ATTEMPTS = Number(process.env.MAX_REPAIR_ATTEMPTS ?? 3);
const RENDER_TIMEOUT_MS = Number(process.env.MANIM_RENDER_TIMEOUT_MS ?? 120_000);
const REQUEST_TIMEOUT_MS = Number(process.env.LLM_REQUEST_TIMEOUT_MS ?? 180_000);
const RATE_LIMIT_RETRY_DELAY_MS = Number(process.env.LLM_RATE_LIMIT_RETRY_DELAY_MS ?? 15_000);
const LLM_MAX_COMPLETION_TOKENS = Number(process.env.LLM_MAX_COMPLETION_TOKENS ?? 4096);
const ROOT = process.cwd();
const SCRIPT_STARTED_AT = performance.now();
const SCENE_HELPERS_FILENAME = "scene_helpers.py";
const DEFAULT_VIDEO_PROMPT =
  "Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.";
const VIDEO_PROMPT = process.env.VIDEO_PROMPT || DEFAULT_VIDEO_PROMPT;

async function main() {
  const startedAt = performance.now();
  const metrics: StepMetric[] = [];
  const validation: Record<string, unknown> = {
    status: "running",
    checks: [],
    errors: [],
  };

  const artifactDir = path.join(
    ROOT,
    "artifacts",
    `smoke-${slugify(VIDEO_PROMPT)}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await mkdir(artifactDir, { recursive: true });
  await writeSceneHelpers(artifactDir);

  try {
    validateEnv();
    logStep(
      `starting smoke test provider=${getProvider()} model=${getModel()} request_timeout_ms=${REQUEST_TIMEOUT_MS} render_timeout_ms=${RENDER_TIMEOUT_MS}`,
    );
    logStep(`artifact_dir=${artifactDir}`);
    await writeFile(
      path.join(artifactDir, "prompt.txt"),
      VIDEO_PROMPT,
      "utf8",
    );

    const plan = await measure(metrics, "planning", () => generatePlan());
    validatePlan(plan);
    await writeJson(path.join(artifactDir, "plan.json"), plan);
    await writeJson(path.join(artifactDir, "brief.json"), plan.brief);
    await writeJson(path.join(artifactDir, "storyboard.json"), plan.storyboard);
    await writeJson(path.join(artifactDir, "visual_contract.json"), plan.visual_contract);
    await writeJson(path.join(artifactDir, "narration_manifest.json"), plan.narration_manifest);

    const codegenStart = performance.now();
    const codegenConcurrency = getCodegenConcurrency();
    logStep(`parallel scene codegen start scenes=${plan.storyboard.scenes.length} concurrency=${codegenConcurrency}`);
    const sceneCodes = await runWithConcurrency(
      plan.storyboard.scenes,
      codegenConcurrency,
      async (scene) => {
        try {
          logStep(`codegen start ${scene.id} class=${scene.class_name}`);
          const generated = await generateSceneCode(plan, scene);
          logStep(`codegen done ${scene.id}`);
          return generated;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`Scene codegen failed for ${scene.id}: ${message}`);
        }
      },
    );
    metrics.push({ name: "parallel_scene_codegen", elapsed_ms: elapsed(codegenStart) });

    const sceneProcessStart = performance.now();
    logStep(`parallel scene process start scenes=${plan.storyboard.scenes.length} max_repairs=${MAX_REPAIR_ATTEMPTS}`);
    const renderResults = await runWithConcurrency(
      plan.storyboard.scenes.map((scene, index) => {
        const code = sceneCodes[index];
        if (!code) throw new Error(`Missing generated code for ${scene.id}`);
        return { scene, code };
      }),
      Math.min(plan.storyboard.scenes.length, Math.max(1, cpus().length - 1)),
      (sceneInput) => processSceneWithRepair(plan, sceneInput.scene, sceneInput.code, artifactDir),
    );
    metrics.push({ name: "parallel_scene_process_with_repair", elapsed_ms: elapsed(sceneProcessStart) });

    const failedRender = renderResults.find((result) => !result.success);
    if (failedRender) {
      await writeJson(path.join(artifactDir, "validation.json"), {
        status: "failed",
        checks: ["env", "planning", "codegen", "static_checks"],
        errors: [failedRender],
      });
      throw new Error(
        `Scene failed for ${failedRender.scene_id}\nCommand: ${failedRender.command}\n${failedRender.error ?? ""}\n${failedRender.stderr_tail ?? ""}`,
      );
    }

    const stitchStart = performance.now();
    logStep("ffmpeg stitch start");
    const finalPath = await stitchScenes(renderResults, artifactDir);
    logStep("ffmpeg stitch done");
    metrics.push({ name: "ffmpeg_stitch", elapsed_ms: elapsed(stitchStart) });

    const finalStats = await stat(finalPath);
    if (finalStats.size <= 0) {
      throw new Error(`Final video is empty: ${finalPath}`);
    }

    const totalElapsedMs = elapsed(startedAt);
    await writeJson(path.join(artifactDir, "metrics.json"), {
      total_elapsed_ms: totalElapsedMs,
      target_seconds: TARGET_VIDEO_SECONDS,
      acceptable_first_pass_seconds: 90,
      metrics,
      renders: renderResults,
      provider: getProvider(),
      model: getModel(),
    });
    await writeJson(path.join(artifactDir, "validation.json"), {
      status: "passed",
      checks: ["env", "planning", "codegen", "static_checks", "render", "stitch", "final_nonempty"],
      errors: [],
      final_video: finalPath,
    });

    console.log(`Smoke test passed in ${(totalElapsedMs / 1000).toFixed(2)}s`);
    console.log(`Artifacts: ${artifactDir}`);
    console.log(`Final video: ${finalPath}`);
  } catch (error) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    await writeJson(path.join(artifactDir, "metrics.json"), {
      total_elapsed_ms: elapsed(startedAt),
      metrics,
      provider: getProvider(),
      model: getModel(),
      failed: true,
    }).catch(() => undefined);
    await writeJson(path.join(artifactDir, "validation.json"), {
      status: "failed",
      errors: [message],
    }).catch(() => undefined);
    console.error(message);
    console.error(`Artifacts: ${artifactDir}`);
    process.exitCode = 1;
  }
}

function validateEnv() {
  switch (getProvider()) {
    case "gemini":
      if (!process.env.GEMINI_API_KEY) {
        throw new Error("GEMINI_API_KEY is missing from .env");
      }
      return;
    case "cerebras":
      if (!process.env.CEREBRAS_API_KEY) {
        throw new Error("CEREBRAS_API_KEY is missing from .env");
      }
      return;
    case "openrouter":
      if (!process.env.OPENROUTER_API_KEY) {
        throw new Error("OPENROUTER_API_KEY is missing from .env");
      }
      return;
  }
}

function getProvider(): "openrouter" | "gemini" | "cerebras" {
  const provider = (process.env.LLM_PROVIDER || "openrouter").toLowerCase();
  if (provider === "gemini" || provider === "google") return "gemini";
  if (provider === "cerebras") return "cerebras";
  return "openrouter";
}

function getModel() {
  if (getProvider() === "gemini") {
    return process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  }
  if (getProvider() === "cerebras") {
    return process.env.CEREBRAS_MODEL || DEFAULT_CEREBRAS_MODEL;
  }
  return process.env.OPENROUTER_MODEL || DEFAULT_MODEL;
}

function getCodegenConcurrency() {
  const configured = Number(process.env.LLM_CODEGEN_CONCURRENCY);
  if (Number.isInteger(configured) && configured > 0) {
    return Math.min(configured, SCENE_COUNT);
  }
  return getProvider() === "cerebras" ? 1 : SCENE_COUNT;
}

function getOpenRouterProviderPreferences() {
  const only = process.env.OPENROUTER_PROVIDER_ONLY;
  if (only) {
    return { only: only.split(",").map((provider) => provider.trim()).filter(Boolean) };
  }
  const sort = process.env.OPENROUTER_PROVIDER_SORT;
  if (sort) {
    return { sort };
  }
  return undefined;
}

function getReasoningPreferences() {
  const effort = process.env.LLM_REASONING_EFFORT;
  const exclude = process.env.LLM_REASONING_EXCLUDE;
  if (!effort && exclude === undefined) return undefined;
  return {
    ...(effort ? { effort } : {}),
    ...(exclude !== undefined ? { exclude: exclude !== "false" } : {}),
  };
}

function getGeminiThinkingConfig() {
  const level =
    process.env.GEMINI_THINKING_LEVEL ||
    (getProvider() === "gemini" && getModel().startsWith("gemini-3") ? "low" : undefined);
  const budget = process.env.GEMINI_THINKING_BUDGET;
  if (!level && !budget) return undefined;
  return {
    ...(level ? { thinkingLevel: level } : {}),
    ...(budget !== undefined ? { thinkingBudget: Number(budget) } : {}),
  };
}

const EDUCATIONAL_ANIMATION_QUALITY_STANDARD = `Educational animation quality standard:
- Treat the video as a short visual lesson, not a slide deck.
- Use a clear narrative pattern: Wrong -> Less Wrong -> Right, Specific -> General, Build Up -> Payoff, or Two Perspectives -> Unity.
- Every scene must answer one learning question and end with one resolved insight.
- Visuals show WHAT changes; narration explains WHY it matters. Do not duplicate narration as long on-screen text.
- Use concrete, tractable examples whenever possible: small numbers, named quantities, visible steps, and values viewers can track mentally.
- Start with the simplest visual core, then progressively reveal supporting labels, arrows, formulas, or transformations.
- The first teaching visual must appear immediately after the title/subtitle fade in. Do not spend the first second on an empty frame or a tiny mark.
- Never show all objects at once. Reveal in 3-5 brisk beats with a short wait after each beat.
- Keep a recurring visual motif across scenes, such as the same triangle, function graph, molecule, process chain, or color roles.
- Color has semantic meaning. The same concept uses the same color across scenes.
- Primary objects are bright and full opacity. Context is dimmer. Guides are faint.
- Avoid generic empty boxes, decorative shapes, or placeholder diagrams. Every visible object must carry meaning.
- Keep on-screen text extremely short: titles 2-5 words, callouts 2-6 words, labels 1-3 words.
- Prefer diagrams, motion, braces, arrows, side labels, and formulas over prose.
- Use at most one compact formula per scene unless the scene is explicitly an equation derivation.
- Do not place formulas near the title. Formula/equation text belongs below or beside the main diagram inside the center safe area.
- Use visual continuity: transform old objects into new meaning when possible instead of abrupt replacement.
- Each scene should have different visual composition from the previous scene: e.g. diagram, compare, transform, final equation.
- If a topic is non-math, still use concrete visual metaphors: process flow, energy transfer, before/after, parts-to-whole, cause/effect.
- If a topic is math, geometry comes before algebra; make the equation feel earned by the visual reveal.`;

const LAYOUT_AND_CHOREOGRAPHY_STANDARD = `Layout and choreography standard:
- Think in 16:9 Manim coordinates. Final visible region is approximately x=-6..6, y=-3.2..3.2.
- Reserve the top band for title only and bottom band for subtitle only. Main content lives in the center band.
- Before finalizing any scene, mentally bucket all objects into vertical bands: title, main diagram, labels/formula, subtitle.
- Minimum spacing between independent objects is 0.3 Manim units. Use VGroup(...).arrange(...) and next_to(..., buff>=0.35) instead of manual magic coordinates.
- Prefer relative positioning from named objects, ORIGIN, and VGroups. Avoid fragile scattered move_to coordinates.
- If a label would sit to the right of the rightmost object, place it above or below instead.
- If the diagram gets wide, shrink the group and reduce spacing before reducing legibility.
- Use fit_to_safe_area on the final diagram group in every scene.
- Deterministic layouts should fill a readable part of the center band: usually 40-75% of frame width and at least 1.15 Manim units tall.
- Every center object that will ever be visible, including late reveals, grids, arrows, braces, formulas, and callouts, must be inside the fitted diagram/start_diagram/end_diagram before it is animated.
- Do not animate a separate center object after fitting unless that object is already a child of the fitted group.
- Keep leader lines, arrows, and callouts short. They must point inside the fitted diagram and never extend toward a frame edge.
- The full diagram should be visually substantial but uncluttered: 3-7 meaningful objects, not 20 tiny items.
- Use animation beats: setup, reveal/transform, evidence, insight. Each beat has run_time 0.35-1.0s and a short self.wait after it.
- Aha reveal should have the longest pause, but keep it brisk: about 0.8-1.0s.
- Never animate words one by one. Animate semantic objects: diagram parts, arrows, braces, formulas, groups.
- Never leave a scene with multiple unrelated groups on screen. Fade old content before a new concept if it competes for attention.`;

async function generatePlan(): Promise<CombinedPlan> {
  const response = await callProviderJson("planning", [
    {
      role: "system",
      content:
        "You are an expert educational animation planner. Return strict JSON only. No markdown.",
    },
    {
      role: "user",
      content: `Plan a ${TARGET_VIDEO_SECONDS}-second Manim video for this request:
${VIDEO_PROMPT}

Requirements:
- Exactly ${SCENE_COUNT} scenes.
- Use class names Scene001, Scene002, Scene003.
- Each scene duration_sec must be 9 to 10 seconds so the full video stays near 30 seconds.
- Treat this as educational cinema: every frame should teach.
- Include a narrative arc: misconception, visual discovery, aha moment.
- The explanation should be visual first. Use simple diagrams, labels, transformations, and formulas only when useful.
- Keep narration plain and declarative. No idioms, puns, or long sentences. Aim for 22-34 spoken words per scene.
- Every scene must have a short visible title and a subtitle/caption matching the narration.
- Titles and subtitles will be rendered by helper functions; keep them short enough for a compact educational video.
- Every scene must choose one visual_pattern from: reveal, compare, transform, equation, flow, diagram_with_labels.
- Every scene must list 4 to 7 visual_elements that the code should render.
- Every scene must define 3 to 5 animation_beats. Each beat says what appears or changes, why it matters, and the recommended animation.
- Every scene must define object_roles mapping each important object to a semantic role and color role.
- Every scene must define one key_visual_question that the scene answers visually.
- Every scene must define one layout_sketch in plain text using zones such as "left: triangle, right: labels, lower: formula".
- Every scene must contain enough actual animation content to fill its duration without stretching: 4-7 play calls, 3-5 visible teaching beats, and no long idle waits.
- Every scene must include a concrete composition_plan that names the intended helper layout:
  reveal -> make_reveal_diagram
  compare -> make_compare_layout
  transform -> make_stage_layout
  equation -> make_equation_layout
  flow -> make_flow_diagram
  diagram_with_labels -> make_diagram_layout
- Reserve the top 12% of the frame for the title and bottom 16% for the subtitle.
- The main diagram must fit inside the center safe area and must not touch any frame edge.
- Avoid dense algebra and tiny labels.
- Do not create generic placeholder boxes. Name concrete visual objects.
- Do not make a scene formula-only. Include a visual object that earns the formula.
- Do not reuse the same layout in all 3 scenes.
- The narration must not describe obvious screen actions. It should explain meaning.

${EDUCATIONAL_ANIMATION_QUALITY_STANDARD}

${LAYOUT_AND_CHOREOGRAPHY_STANDARD}

- Return exactly this JSON shape:
{
  "brief": {
    "topic": string,
    "audience": string,
    "target_duration_sec": number,
    "misconception": string,
    "aha_moment": string,
    "style": string,
    "narrative_pattern": "Wrong -> Less Wrong -> Right | Specific -> General | Build Up -> Payoff | Two Perspectives -> Unity",
    "recurring_visual_motif": string,
    "color_semantics": object
  },
  "storyboard": {
    "scenes": [
      {
        "id": "scene_001",
        "class_name": "Scene001",
        "title": string,
        "learning_goal": string,
        "key_visual_question": string,
        "aha_moment_flag": boolean,
        "visual_pattern": "reveal | compare | transform | equation | flow | diagram_with_labels",
        "visual_elements": string[],
        "object_roles": object,
        "composition_plan": string,
        "layout_sketch": string,
        "animation_beats": [
          { "beat": string, "visual_change": string, "why_it_matters": string, "animation": string, "duration_sec": number }
        ],
        "visual_plan": "Include title text at the top, main diagram in the center safe area, and narration subtitle at the bottom.",
        "narration": string,
        "duration_sec": number
      }
    ]
  },
  "visual_contract": {
      "palette": object,
      "typography": object,
      "layout_rules": [
        "Every scene has a title at top center with font size 30-34.",
        "Every scene has a subtitle at bottom center with font size 18-22.",
        "All diagrams stay within x=-5.8..5.8 and y=-2.4..2.4.",
        "No object may touch or cross the frame edge.",
        "Use scale(0.75) or smaller diagrams if needed.",
        "Primary elements use opacity 1.0, context elements use opacity 0.4, guide elements use opacity 0.15.",
        "Use a cohesive palette across all scenes."
      ],
    "recurring_objects": string[]
  },
  "narration_manifest": {
    "language": "en-IN",
    "scenes": [
      { "id": "scene_001", "text": string, "duration_sec": number }
    ]
  }
}`,
    },
  ]);
  return response as CombinedPlan;
}

const PATTERN_HELPER_GUIDE = `Available generic pattern helpers:
- safe_center_layout(items, direction=RIGHT, buff=0.35): deterministic center layout for rows, columns, or compact groups.
- two_column_layout(left_core, right_core, left_label="Before", right_label="After"): deterministic two-panel comparison.
- formula_below_layout(visual_core, formula): visual above, formula below, fitted as one unit.
- callout_stack(["short label", "short label"], colors=None): compact aligned callout labels.
- validate_layout(diagram): fail-fast geometry check for final center diagram bounds and minimum size.
- make_reveal_diagram(main_core, callouts): left-weighted main visual with stacked callouts on the right.
- make_compare_layout(left_core, right_core, left_label="Before", right_label="After"): alias for two_column_layout.
- make_stage_layout(core): centers one state for transform scenes.
- make_equation_layout(visual_core, formula): balanced visual plus formula layout.
- make_flow_diagram(labels, colors=None): 3-4 labeled boxes connected by arrows.
- make_diagram_layout(core, labels): central diagram with labels arranged around it.
- make_axes_frame(x_range=(-3, 3, 1), y_range=(-2, 2, 1), width=4.8, height=2.5): compact axes for graph scenes.
- make_right_angle_marker(corner=ORIGIN, size=0.28, color=WARNING_COLOR): manual right-angle marker.
- make_measure_brace(mobject, text, direction=DOWN, color=TEXT_COLOR): brace plus compact label.
Use these helpers as layout scaffolds. The code may animate named child objects, but every center object must already belong to a deterministic fitted layout.`;

const CODEGEN_EXCELLENCE_CHECKLIST = `Before returning code, perform this mental checklist:
1. Story fidelity: the scene answers key_visual_question and implements animation_beats in order.
2. Concrete visuals: no empty placeholder boxes; every object maps to a visual_element or object_roles entry.
3. Progressive reveal: the first frame is simple, then 2-4 meaningful additions or transformations occur.
4. Visual hierarchy: primary objects bright, supporting labels smaller, guide marks faint.
5. Text budget: no on-screen prose except title, subtitle helper, short labels, and compact formula/callouts.
6. Band layout: title top, diagram center, formula/labels center-lower, subtitle bottom. Nothing invades title/subtitle bands.
7. Collision check: labels are arranged with VGroup/next_to and do not share the same approximate y-range unless arranged.
8. Safe frame: final diagram variable is passed through fit_to_safe_area after all center objects are grouped.
9. Fitted-group integrity: every center object animated after the title/subtitle appears is already inside diagram, start_diagram, end_diagram, or another group passed through fit_to_safe_area.
10. Animation validity: do not animate objects that are already replaced or not part of the current visible group.
11. API validity: only use Manim CE 0.19-safe primitives and helpers from scene_helpers.`;

async function generateSceneCode(plan: CombinedPlan, scene: PlanScene): Promise<SceneCode> {
  const response = await callProviderJson(`codegen ${scene.id}`, [
    {
      role: "system",
      content:
        "You write safe, simple Manim Community Edition Python scenes. Return strict JSON only. No markdown.",
    },
    {
      role: "user",
      content: `Generate one independently renderable Manim CE scene file.

Scene:
${JSON.stringify(scene, null, 2)}

Visual contract:
${JSON.stringify(plan.visual_contract, null, 2)}

${PATTERN_HELPER_GUIDE}

${EDUCATIONAL_ANIMATION_QUALITY_STANDARD}

${LAYOUT_AND_CHOREOGRAPHY_STANDARD}

${CODEGEN_EXCELLENCE_CHECKLIST}

Generic scene contract:
- visual_pattern="${scene.visual_pattern}"
- visual_elements=${JSON.stringify(scene.visual_elements)}
- Use scene.animation_beats as the source of truth for animation order.
- Use scene.object_roles to decide colors and semantic labels.
- Use scene.layout_sketch only to choose a deterministic layout helper. Do not hand-position final scene groups with scattered move_to coordinates.
- Use the chosen visual_pattern to organize the center diagram:
  - reveal: build one main_core and 2-3 compact callouts with callout_stack(...), then call make_reveal_diagram(main_core, callouts).
  - compare: build left_core and right_core, then call two_column_layout(left_core, right_core, "Before", "After").
  - transform: build start_core and end_core, create start_diagram = make_stage_layout(start_core) and end_diagram = make_stage_layout(end_core), then use ReplacementTransform(start_diagram, end_diagram). Do not transform raw child objects into unfitted target objects.
  - equation: build visual_core and formula = make_formula(...), then call formula_below_layout(visual_core, formula).
  - flow: call make_flow_diagram(["Step 1", "Step 2", "Step 3"]) and add small topic-specific labels if useful.
  - diagram_with_labels: build core diagram and label/callout objects, then call make_diagram_layout(core, [label1, label2]).
- This pattern system is generic. Do not hardcode topic-specific helper functions.
- Never pass an empty list to a pattern helper. If a pattern needs labels or callouts, create at least two compact make_callout(...) objects.
- Do not produce generic "Before" / "After" empty panels unless the objects inside clearly differ. The right panel must contain a concrete transformed or corrected visual.
- For compare scenes, both sides must be meaningful and labeled with short concept labels.
- For transform scenes, show a visible start state and a visibly different end state.
- For equation scenes, the formula must be earned by a visible diagram, not placed alone.
- For flow scenes, box labels must be concrete process steps, not vague words like "Step 1".

Hard rules:
- Return JSON: { "class_name": "${scene.class_name}", "code": string }
- The code must define exactly class ${scene.class_name}(Scene).
- Use exactly these imports and no others:
  from manim import *
  from scene_helpers import *
- Do not import numpy. If you need a length or angle, use simple fixed values or simple Manim points.
- Do not use math.hypot, math.sqrt, or sqrt. Use simple fixed decimal approximations like 1.41, 1.73, and 5.0.
- Do not import os, sys, subprocess, pathlib, shutil, socket, requests, urllib, http, json, or time.
- Do not read/write files, open files, use network calls, or run subprocesses.
- Prefer Text, MathTex, VGroup, Polygon, Square, Line, Arrow, Brace, and simple transforms.
- Avoid Star, NumberPlane, always_redraw, updaters, ValueTracker, Matrix, Table, DecimalNumber, and complex graph APIs unless absolutely necessary.
- Available helper colors: PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, SUCCESS_COLOR, WARNING_COLOR, MUTED_COLOR, TEXT_COLOR.
- Use MathTex raw strings where needed.
- Do not use Text/MathTex keyword coloring such as t2c or t2g. If coloring equation terms, create separate MathTex objects or use one color.
- Do not use RightAngle(). Draw right-angle markers manually with two or three short Line objects.
- Directional arguments must use Manim constants like UP, DOWN, LEFT, RIGHT, ORIGIN. Never use strings such as "top", "right", "left", or "bottom" for aligned_edge.
- NumPy arrays do not have .normalize(); use Manim normalize(vector), simple fixed offsets, or avoid normal-vector math.
- NumPy arrays do not have .rotate(); use rotate_vector(vector, angle) for vectors, or avoid rotated geometry.
- Do not use Axes.get_tangent_line(). Draw tangent or slope lines manually with Line(start, end).
- Use Square(side_length=number), never Square(side=...).
- Do not rotate Square objects. If an angled square is needed, use Polygon with four explicit points, or use an axis-aligned square as an area representation.
- Keep individual shapes modest before fitting: avoid Square/Circle/Rectangle sizes above 2.6 unless the whole containing group is immediately passed through fit_to_safe_area.
- Avoid internal grid loops unless essential. Prefer one compact area label or brace; if guide lines are needed, create 1-3 short explicit Line objects that sit fully inside the fitted group.
- Keep the code concise: under 140 lines, simple geometry, no helper classes, no complex calculations.
- Shorter, correct, visually clear code beats elaborate fragile code.
- Prioritize reliable explanatory layout over exact construction.
- Use only simple fixed-size shapes and labels. Avoid complex coordinate calculations.
- Every scene must start construct() with setup_scene(self).
- Every scene must create title = make_title("${escapeForPrompt(scene.title)}") and subtitle = make_subtitle("${escapeForPrompt(scene.narration)}").
- Add title and subtitle with self.play(FadeIn(title), FadeIn(subtitle), run_time=0.4) before the main diagram.
- Use helpers for layout and common primitives: make_title, make_subtitle, make_formula, make_labeled_box, make_callout, make_flow_arrow, fit_to_safe_area, and fadeout_all.
- Prefer high-level pattern helpers when they match the scene: make_reveal_diagram, make_compare_layout, make_stage_layout, make_equation_layout, make_flow_diagram, make_diagram_layout, make_axes_frame, make_right_angle_marker, make_measure_brace.
- Build topic-specific visuals in the scene code using simple Manim primitives. Do not rely on topic-specific helper functions.
- Make the diagram visually substantial: include at least three visible center elements from visual_elements.
- The first main self.play after title/subtitle must reveal a meaningful central diagram group, not a tiny mark, single dot, or mostly empty frame.
- Use at least one of: Brace, Arrow, surrounding highlight, color transition, or ReplacementTransform to make the relationship visible.
- For flow/compare layouts, use make_labeled_box and make_flow_arrow. For formulas, use make_formula.
- Put the central teaching objects into a variable named diagram using one deterministic layout helper: safe_center_layout, two_column_layout, formula_below_layout, make_reveal_diagram, make_stage_layout, make_flow_diagram, or make_diagram_layout.
- Do not call fit_to_safe_area directly unless wrapping a single already-arranged group; prefer deterministic helpers because they include fitting and spacing.
- Include every later-revealed center object inside diagram before the deterministic layout helper is called. Do not create separate center objects outside diagram and animate them later.
- After creating diagram, call validate_layout(diagram) before animating center objects.
- Never create custom title/subtitle Text directly. Use the helpers.
- Never create a subtitle from one long Text(narration_text, ...).
- Use a monospace font for all Text: font="Menlo".
- Minimum text font size is 18.
- Add Manim subcaption metadata with self.add_subcaption("${escapeForPrompt(scene.narration)}", duration=${Math.max(2, Math.round(scene.duration_sec))}).
- The title must fit in one line; the subtitle may be two short Text lines if needed.
- Keep title and subtitle static after they appear. Do not animate partial words or use set_color_by_tex.
- Keep the main diagram inside a variable named diagram and let the deterministic layout helper fit it to the safe area.
- Keep the main diagram inside a variable named diagram and always create it with a deterministic layout helper.
- For transform scenes, every object that appears after a transform must be inside a fitted diagram or fitted end_diagram before it is animated.
- Animate named variables directly. Do not access diagram contents with numeric indexes such as diagram[4].
- Keep all objects on screen with modest font sizes. Use x coordinates within -5.8..5.8 and y coordinates within -2.4..2.4 for the diagram.
- Do not place large squares or labels near the top or bottom text bands.
- Do not put labels outside the fitted diagram after calling fit_to_safe_area. Labels must be included inside diagram before fitting.
- If using MathTex labels next to shapes, keep font_size 24-30 and include them in the same VGroup as the shape before fitting.
- Use named variables for each semantic object: e.g. base_square, height_square, hypotenuse_square, energy_arrow, input_box.
- Use a very dark background consistently.
- Use opacity layering: primary objects opacity 1.0, contextual objects opacity 0.4, structural guide objects opacity 0.15.
- Do not pass opacity=... to Line, Text, MathTex, Polygon, or Square constructors. Use fill_opacity, stroke_opacity, or .set_opacity(...) instead.
- Do not pass opacity=... to FadeIn or any Animation.
- Use brisk waits after animations: self.wait(0.2-0.35) after normal reveals, and self.wait(0.8-1.0) after the key aha/formula reveal.
- For a 9-10 second scene, prefer 4-7 play calls total. Use grouped animations in each play call to fit more explanation without making the scene feel busy.
- Use ReplacementTransform when replacing one equation/text with another; do not Write new text over old text.
- Clean up at scene end with fadeout_all(self, run_time=0.5).
- Use Group(*self.mobjects) for cleanup, never VGroup(*self.mobjects).
- Approximate the requested duration using brisk animations and waits with real visual changes. Do not rely on long waits to fill time, and do not let one scene exceed its requested duration by more than 0.5s.
- Avoid custom fonts and external assets.
- The scene must render with: uv run manim -ql ${scene.id}.py ${scene.class_name}`,
    },
  ]);
  return response as SceneCode;
}

async function repairSceneCode(
  plan: CombinedPlan,
  scene: PlanScene,
  currentCode: string,
  failure: string,
  attempt: number,
): Promise<SceneCode> {
  const response = await callProviderJson(`repair ${scene.id} attempt ${attempt}`, [
    {
      role: "system",
      content:
        "You repair Manim Community Edition Python scenes. Return strict JSON only. No markdown.",
    },
    {
      role: "user",
      content: `Repair this Manim scene so it passes the exact failure below.

Scene:
${JSON.stringify(scene, null, 2)}

Visual contract:
${JSON.stringify(plan.visual_contract, null, 2)}

Failure:
${failure}

Current code:
\`\`\`python
${currentCode}
\`\`\`

Return JSON: { "class_name": "${scene.class_name}", "code": string }

Repair rules:
- Make the smallest practical change that fixes the failure.
- Preserve setup_scene(self), make_title, make_subtitle, fit_to_safe_area, fadeout_all, and self.add_subcaption.
- Prefer repairing layout by using deterministic helpers: safe_center_layout, two_column_layout, formula_below_layout, callout_stack, make_reveal_diagram, make_stage_layout, make_flow_diagram, make_diagram_layout.
- Preserve the scene's key_visual_question, visual_elements, object_roles, and animation_beats. Do not degrade into generic placeholders during repair.
- Keep all earlier hard rules: no extra imports, no numpy, no RightAngle(), no numeric diagram indexes, no VGroup(*self.mobjects), no custom subtitle Text.
- If a frame-safe failure mentions top/bottom/left/right, shrink the diagram by calling fit_to_safe_area with smaller max_width/max_height, or move diagram y closer to 0.
- If visual QA says sparse, dim, or low contrast, enlarge the central diagram, use brighter helper colors, increase stroke_width, and ensure at least three visual_elements are visible in the center safe area before the scene ends.
- If the scene contains a blank panel, blank square, or placeholder object, replace it with a concrete visual from visual_elements.
- If layout is crowded, first shorten labels, then arrange objects with VGroup(...).arrange(..., buff>=0.35), then fit_to_safe_area.
- If validate_layout fails, rebuild the center diagram with a deterministic layout helper and call validate_layout(diagram) again.
- If a Manim API error mentions an unexpected keyword, remove that keyword or replace it with the correct Manim pattern.
- If an animation uses opacity=, remove that keyword and set opacity on the mobject before the animation if needed.
- If Square(side=...) appears, replace it with Square(side_length=<simple fixed number>).
- If a Square variable is rotated, remove the rotation and use an axis-aligned square or Polygon with explicit vertices.
- If an animated center object is not inside a fitted diagram/group, add it to the group before fit_to_safe_area and animate that named child from the fitted group.
- If leader lines, grids, arrows, or callouts extend toward an edge, shorten or remove them and keep only compact labels inside the fitted diagram.
- If a transform target goes outside the safe frame, fit the full end_diagram before using ReplacementTransform.
- If Axes.get_tangent_line fails or appears in the code, replace it with a manual Line between two explicit points.
- If the failure is about NumPy arrays, avoid vector object methods and use simple fixed layout instead.`,
    },
  ]);
  return response as SceneCode;
}

async function callProviderJson(label: string, messages: ChatMessage[]): Promise<unknown> {
  return retryJsonCall(label, () => callProviderJsonOnce(messages));
}

async function callProviderJsonOnce(messages: ChatMessage[]): Promise<unknown> {
  if (getProvider() === "gemini") {
    return callGeminiJson(messages);
  }
  if (getProvider() === "cerebras") {
    return callCerebrasJson(messages);
  }
  return callOpenRouterJson(messages);
}

async function callOpenRouterJson(messages: ChatMessage[]): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost/eduvid-smoke",
        "X-Title": "Eduvid Smoke Test",
      },
      body: JSON.stringify({
        model: getModel(),
        messages,
        temperature: 0.25,
        max_completion_tokens: LLM_MAX_COMPLETION_TOKENS,
        provider: getOpenRouterProviderPreferences(),
        reasoning: getReasoningPreferences(),
        response_format: { type: "json_object" },
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`OpenRouter request failed: HTTP ${response.status}\n${text}`);
    }

    const body = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error(`OpenRouter response did not include message content\n${text}`);
    }

    return parseJsonObject(content);
  } finally {
    clearTimeout(timeout);
  }
}

async function callCerebrasJson(messages: ChatMessage[]): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(CEREBRAS_API_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${process.env.CEREBRAS_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: getModel(),
        messages,
        temperature: 0.25,
        max_completion_tokens: LLM_MAX_COMPLETION_TOKENS,
        reasoning: getReasoningPreferences(),
        response_format: { type: "json_object" },
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Cerebras request failed: HTTP ${response.status}\n${text}`);
    }

    const body = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error(`Cerebras response did not include message content\n${text}`);
    }

    return parseJsonObject(content);
  } finally {
    clearTimeout(timeout);
  }
}

async function retryJsonCall(label: string, fn: () => Promise<unknown>): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    logStep(`llm request start label="${label}" attempt=${attempt} provider=${getProvider()} model=${getModel()}`);
    const startedAt = performance.now();
    try {
      const result = await fn();
      logStep(`llm request done label="${label}" attempt=${attempt} elapsed_ms=${elapsed(startedAt)}`);
      return result;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      logStep(
        `llm request failed label="${label}" attempt=${attempt} elapsed_ms=${elapsed(startedAt)} error=${summarizeForLog(message)}`,
      );
      if (attempt < 2) {
        const retryDelayMs = isRateLimitError(message) ? RATE_LIMIT_RETRY_DELAY_MS : 1500;
        logStep(`llm retry wait label="${label}" delay_ms=${retryDelayMs}`);
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function isRateLimitError(message: string) {
  return /\b(429|rate limit|quota|too_many_tokens|token_quota_exceeded)\b/i.test(message);
}

async function callGeminiJson(messages: ChatMessage[]): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const system = messages.find((message) => message.role === "system")?.content;
    const userText = messages
      .filter((message) => message.role === "user")
      .map((message) => message.content)
      .join("\n\n");
    const url = `${GEMINI_API_URL_BASE}/${encodeURIComponent(getModel())}:generateContent`;
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY ?? "",
      },
      body: JSON.stringify({
        systemInstruction: system
          ? {
              parts: [{ text: system }],
            }
          : undefined,
        contents: [
          {
            role: "user",
            parts: [{ text: userText }],
          },
        ],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: "application/json",
          thinkingConfig: getGeminiThinkingConfig(),
        },
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Gemini request failed: HTTP ${response.status}\n${text}`);
    }

    const body = JSON.parse(text) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const content = body.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("");
    if (!content) {
      throw new Error(`Gemini response did not include text content\n${text}`);
    }
    return parseJsonObject(content);
  } finally {
    clearTimeout(timeout);
  }
}

function parseJsonObject(content: string): unknown {
  const trimmed = stripCodeFence(content).trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(`Could not parse JSON content:\n${content}`);
  }
}

function validatePlan(plan: CombinedPlan) {
  if (!plan || typeof plan !== "object") throw new Error("Plan is not an object");
  if (!plan.brief || !plan.storyboard || !plan.visual_contract || !plan.narration_manifest) {
    throw new Error("Plan is missing required top-level keys");
  }
  const scenes = plan.storyboard.scenes;
  if (!Array.isArray(scenes) || scenes.length !== SCENE_COUNT) {
    throw new Error(`Plan must include exactly ${SCENE_COUNT} scenes`);
  }
  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index];
    const expectedId = `scene_${String(index + 1).padStart(3, "0")}`;
    const expectedClass = `Scene${String(index + 1).padStart(3, "0")}`;
    const allowedPatterns = new Set(["reveal", "compare", "transform", "equation", "flow", "diagram_with_labels"]);
    if (scene.id !== expectedId) throw new Error(`Expected scene id ${expectedId}, got ${scene.id}`);
    if (scene.class_name !== expectedClass) {
      throw new Error(`Expected class ${expectedClass}, got ${scene.class_name}`);
    }
    if (!allowedPatterns.has(scene.visual_pattern)) {
      throw new Error(`${scene.id} has invalid visual_pattern: ${scene.visual_pattern}`);
    }
    if (!Array.isArray(scene.visual_elements) || scene.visual_elements.length < 3) {
      throw new Error(`${scene.id} must include at least 3 visual_elements`);
    }
    if (!scene.visual_plan || !scene.narration) {
      throw new Error(`${scene.id} is missing visual_plan or narration`);
    }
    if (typeof scene.duration_sec !== "number" || scene.duration_sec < 5 || scene.duration_sec > 15) {
      throw new Error(`${scene.id} has invalid duration_sec`);
    }
  }
}

function runStaticSafetyChecks(code: string, className: string, filename: string) {
  const codeWithoutComments = code
    .split("\n")
    .map((line) => line.replace(/#.*/, ""))
    .join("\n");
  const bannedPatterns = [
    /\bimport\s+(os|sys|subprocess|pathlib|shutil|socket|requests|urllib|http|json|time|numpy|np)\b/,
    /\bfrom\s+(os|sys|subprocess|pathlib|shutil|socket|requests|urllib|http|json|time|numpy|np)\b/,
    /\bnp\./,
    /\bmath\./,
    /\bsqrt\s*\(/,
    /\bBACKGROUND_COLOR\b/,
    /\bopen\s*\(/,
    /\bexec\s*\(/,
    /\beval\s*\(/,
    /\b__import__\s*\(/,
    /\bcompile\s*\(/,
    /\binput\s*\(/,
    /\baligned_edge\s*=\s*["']/,
    /\.normalize\s*\(/,
    /\([A-Za-z_]\w*\s*-\s*[A-Za-z_]\w*\)\.rotate\s*\(/,
    /\bRightAngle\s*\(/,
    /\.get_tangent_line\s*\(/,
    /\bset_color_by_tex\s*\(/,
    /\bt2[ca-z]\s*=/,
    /\bdiagram\s*\[\s*\d+\s*\]/,
    /\bVGroup\s*\(\s*\*self\.mobjects\s*\)/,
    /\bsubtitle\s*=\s*Text\s*\(/,
    /\bText\s*\(\s*narration_text\b/,
    /\btitle\s*=\s*Text\s*\(/,
    /\bsubtitle\s*=\s*VGroup\s*\(/,
    /Square\s*\(\s*side_length\s*=\s*[^)]*get_length\s*\(/,
    /Square\s*\([^)]*\bside\s*=/,
    /Square\s*\(\s*side_length\s*=\s*(hypotenuse_length|side_[a-zA-Z_]+length|leg_[a-zA-Z_]+|hyp_[a-zA-Z_]+|[a-zA-Z_]+_len)/,
    /\b\w*square\w*\.rotate\s*\(/,
    /\b(Line|Text|MathTex|Polygon|Square)\s*\([^)]*\bopacity\s*=/,
    /\bFadeIn\s*\([^)]*\bopacity\s*=/,
  ];
  for (const pattern of bannedPatterns) {
    if (pattern.test(codeWithoutComments)) {
      throw new Error(`Static safety check failed for ${filename}: banned pattern ${pattern}`);
    }
  }
  if (!/from\s+manim\s+import\s+\*/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing "from manim import *"`);
  }
  if (!/from\s+scene_helpers\s+import\s+\*/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing "from scene_helpers import *"`);
  }
  const importLines = code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("import ") || line.startsWith("from "));
  const allowedImports = new Set(["from manim import *", "from scene_helpers import *"]);
  const extraImports = importLines.filter((line) => !allowedImports.has(line));
  if (extraImports.length > 0) {
    throw new Error(`Static safety check failed for ${filename}: extra imports are not allowed: ${extraImports.join(", ")}`);
  }
  const classPattern = new RegExp(`class\\s+${className}\\s*\\(\\s*Scene\\s*\\)\\s*:`);
  if (!classPattern.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing class ${className}(Scene)`);
  }
  const sceneSubclassMatches = [...code.matchAll(/class\s+\w+\s*\(\s*Scene\s*\)\s*:/g)];
  if (sceneSubclassMatches.length !== 1) {
    throw new Error(`Static safety check failed for ${filename}: expected exactly one Scene subclass`);
  }
  if (!/\bsetup_scene\s*\(\s*self\s*\)/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing setup_scene(self)`);
  }
  if (!/^\s*setup_scene\s*\(\s*self\s*\)/m.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: construct() must call setup_scene(self); defining a method is not enough`);
  }
  if (!/\btitle\s*=\s*make_title\s*\(/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing helper title`);
  }
  if (!/\bsubtitle\s*=\s*make_subtitle\s*\(/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing helper subtitle`);
  }
  const deterministicLayoutPattern =
    /\b(safe_center_layout|two_column_layout|formula_below_layout|make_reveal_diagram|make_compare_layout|make_stage_layout|make_equation_layout|make_flow_diagram|make_diagram_layout)\s*\(/;
  if (!deterministicLayoutPattern.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing deterministic safe layout helper`);
  }
  if (!/\bvalidate_layout\s*\(\s*(diagram|start_diagram|end_diagram)\s*\)/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing validate_layout(diagram)`);
  }
  if (!/\bfadeout_all\s*\(\s*self/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing fadeout_all(self) cleanup`);
  }
  if (!/\bself\.add_subcaption\s*\(/.test(code)) {
    throw new Error(`Static safety check failed for ${filename}: missing self.add_subcaption metadata`);
  }
}

function normalizeGeneratedManimCode(code: string): string {
  let normalized = code
    .replace(/\n\s*}\s*$/g, "\n")
    .replace(/\bVGroup\s*\(\s*\*self\.mobjects\s*\)/g, "Group(*self.mobjects)")
    .replace(/^\s*self\.camera\.background_color\s*=\s*.+$/gm, "        setup_scene(self)")
    .replace(/\bFadeIn\s*\(([^)\n]*),\s*opacity\s*=\s*[\d.]+\s*\)/g, "FadeIn($1)")
    .replace(/\bmath\.hypot\s*\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)/g, (_match, a: string, b: string) =>
      Math.hypot(Number(a), Number(b)).toFixed(4).replace(/\.?0+$/u, ""),
    )
    .replace(/\b(?:math\.)?sqrt\s*\(\s*([0-9.]+)\s*\)/g, (_match, value: string) =>
      Math.sqrt(Number(value)).toFixed(4).replace(/\.?0+$/u, ""),
    )
    .replace(/\(([^(),\n]*(?:RIGHT|LEFT|UP|DOWN)[^(),\n]*)\)\.rotate\(([^)]*)\)/g, "rotate_vector(($1), $2)")
    .replace(/\b([A-Za-z_]\w*)\.normalize\(\)/g, "normalize($1)")
    .replace(/\(([^()\n]+)\)\.normalize\(\)/g, "normalize($1)")
    .replace(/\bText\s*\(([^)\n]*)(\))/g, (match, args: string, close: string) => {
      if (/\bfont\s*=/.test(args)) return match;
      return `Text(${args}, font="Menlo"${close}`;
    });
  if (!/^\s*setup_scene\s*\(\s*self\s*\)/m.test(normalized)) {
    normalized = normalized.replace(
      /^(\s*)def\s+construct\s*\(\s*self\s*\)\s*:\s*$/m,
      "$1def construct(self):\n$1    setup_scene(self)",
    );
  }
  normalized = normalized.replace(
    /^(\s*)make_diagram_layout\s*\(\s*diagram\s*\)\s*$/m,
    "$1diagram = make_diagram_layout(diagram, [])",
  );
  if (!/\bvalidate_layout\s*\(\s*(diagram|start_diagram|end_diagram)\s*\)/.test(normalized)) {
    normalized = normalized.replace(
      /^(\s*)(diagram|start_diagram|end_diagram)\s*=\s*(safe_center_layout|two_column_layout|formula_below_layout|make_reveal_diagram|make_compare_layout|make_stage_layout|make_equation_layout|make_flow_diagram|make_diagram_layout)\s*\([^\n]*\)\s*$/m,
      (match, indent: string, variableName: string) => `${match}\n${indent}validate_layout(${variableName})`,
    );
  }
  return normalized;
}

async function writeSceneHelpers(artifactDir: string) {
  await writeFile(path.join(artifactDir, SCENE_HELPERS_FILENAME), SCENE_HELPERS_PYTHON, "utf8");
}

const SCENE_HELPERS_PYTHON = String.raw`from manim import *

BG = "#0B0F14"
BLUE = "#3BA7FF"
GREEN = "#45C46A"
ORANGE = "#FF9F1C"
YELLOW = "#F4D35E"
WHITE = "#F6F7FB"
MUTED = "#8A94A6"
PRIMARY_COLOR = BLUE
SECONDARY_COLOR = GREEN
ACCENT_COLOR = ORANGE
SUCCESS_COLOR = GREEN
WARNING_COLOR = YELLOW
MUTED_COLOR = MUTED
TEXT_COLOR = WHITE


def setup_scene(scene):
    scene.camera.background_color = BG


def _wrap_text(text, width=54, max_lines=2):
    words = str(text).split()
    lines = []
    current = ""
    for word in words:
        candidate = word if not current else current + " " + word
        if len(candidate) <= width:
            current = candidate
        else:
            if current:
                lines.append(current)
            current = word
    if current:
        lines.append(current)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        if len(lines[-1]) > width - 3:
            lines[-1] = lines[-1][: width - 3].rstrip()
        lines[-1] = lines[-1].rstrip(".") + "..."
    return lines or [""]


def _scale_down_to(mobject, max_width=None, max_height=None):
    if max_width is not None and mobject.width > max_width and mobject.width > 0:
        mobject.scale_to_fit_width(max_width)
    if max_height is not None and mobject.height > max_height and mobject.height > 0:
        mobject.scale_to_fit_height(max_height)
    return mobject


def _scale_up_to_min(mobject, min_width=None, min_height=None, max_width=None, max_height=None):
    if mobject.width <= 0 or mobject.height <= 0:
        return mobject
    factors = []
    if min_width is not None and mobject.width < min_width:
        factors.append(min_width / mobject.width)
    if min_height is not None and mobject.height < min_height:
        factors.append(min_height / mobject.height)
    if not factors:
        return mobject
    factor = max(factors)
    if max_width is not None:
        factor = min(factor, max_width / mobject.width)
    if max_height is not None:
        factor = min(factor, max_height / mobject.height)
    if factor > 1:
        mobject.scale(factor)
    return mobject


def make_title(text):
    title = Text(str(text), font="Menlo", font_size=30, color=WHITE)
    _scale_down_to(title, max_width=9.8)
    return title.to_edge(UP, buff=0.24)


def make_subtitle(text):
    lines = [
        Text(line, font="Menlo", font_size=19, color=WHITE)
        for line in _wrap_text(text, width=58, max_lines=2)
    ]
    text_group = VGroup(*lines).arrange(DOWN, buff=0.06)
    _scale_down_to(text_group, max_width=10.5)
    bar = RoundedRectangle(
        width=11.25,
        height=max(0.68, text_group.height + 0.28),
        corner_radius=0.08,
        stroke_width=0,
        fill_color=BLACK,
        fill_opacity=0.52,
    )
    group = VGroup(bar, text_group)
    text_group.move_to(bar.get_center())
    return group.to_edge(DOWN, buff=0.22)


def fit_to_safe_area(mobject, max_width=6.8, max_height=2.35, y=0.0):
    _scale_down_to(mobject, max_width=max_width, max_height=max_height)
    return mobject.move_to(ORIGIN + DOWN * abs(y) if y < 0 else ORIGIN + UP * y)


def _as_group(items):
    if isinstance(items, (list, tuple)):
        return Group(*[item for item in items if item is not None])
    return Group(items)


def validate_layout(mobject, max_width=6.9, max_height=2.45, min_width=0.65, min_height=0.32):
    if mobject.width > max_width + 0.08:
        raise ValueError("layout too wide for center safe area")
    if mobject.height > max_height + 0.08:
        raise ValueError("layout too tall for center safe area")
    if mobject.width < min_width or mobject.height < min_height:
        raise ValueError("layout too small to read")
    left = mobject.get_left()[0]
    right = mobject.get_right()[0]
    bottom = mobject.get_bottom()[1]
    top = mobject.get_top()[1]
    if left < -5.9 or right > 5.9 or bottom < -2.45 or top > 2.45:
        raise ValueError("layout outside center safe area")
    return mobject


def safe_center_layout(items, direction=RIGHT, buff=0.35, max_width=6.8, max_height=2.35, y=0.0, min_width=3.2, min_height=1.15):
    group = _as_group(items)
    if len(group.submobjects) > 1:
        group.arrange(direction, buff=buff)
    fit_to_safe_area(group, max_width=max_width, max_height=max_height, y=y)
    _scale_up_to_min(group, min_width=min_width, min_height=min_height, max_width=max_width, max_height=max_height)
    group.move_to(ORIGIN + DOWN * abs(y) if y < 0 else ORIGIN + UP * y)
    validate_layout(group, max_width=max_width, max_height=max_height)
    return group


def callout_stack(labels, colors=None, font_size=19, max_width=2.55):
    palette = colors or [ACCENT_COLOR, SECONDARY_COLOR, WARNING_COLOR, TEXT_COLOR]
    callouts = []
    for index, label in enumerate(list(labels)[:4]):
        if isinstance(label, Mobject):
            callout = label
            _scale_down_to(callout, max_width=max_width, max_height=0.45)
        else:
            callout = make_callout(label, color=palette[index % len(palette)], max_width=max_width, font_size=font_size)
        callouts.append(callout)
    if not callouts:
        callouts = [make_callout("Key idea", color=ACCENT_COLOR, max_width=max_width, font_size=font_size)]
    stack = VGroup(*callouts).arrange(DOWN, aligned_edge=LEFT, buff=0.16)
    _scale_down_to(stack, max_width=max_width, max_height=1.8)
    return stack


def two_column_layout(left_core, right_core, left_label="Before", right_label="After"):
    def panel(core, label, color):
        frame = RoundedRectangle(
            width=2.95,
            height=1.92,
            corner_radius=0.08,
            stroke_color=color,
            stroke_width=2,
            fill_color=color,
            fill_opacity=0.08,
        )
        label_obj = Text(str(label), font="Menlo", font_size=18, color=color)
        _scale_down_to(label_obj, max_width=2.5)
        label_obj.next_to(frame, UP, buff=0.08)
        _scale_down_to(core, max_width=2.35, max_height=1.25)
        core.move_to(frame.get_center())
        return Group(frame, label_obj, core)

    return safe_center_layout(
        [panel(left_core, left_label, MUTED), panel(right_core, right_label, SUCCESS_COLOR)],
        direction=RIGHT,
        buff=0.42,
        max_width=6.8,
        max_height=2.35,
    )


def formula_below_layout(visual_core, formula):
    _scale_down_to(visual_core, max_width=5.2, max_height=1.45)
    _scale_down_to(formula, max_width=5.2, max_height=0.55)
    return safe_center_layout([visual_core, formula], direction=DOWN, buff=0.24, max_width=6.8, max_height=2.35)


def make_labeled_box(label, color=BLUE, width=1.25, height=0.72, font_size=24):
    box = RoundedRectangle(
        width=width,
        height=height,
        corner_radius=0.08,
        stroke_color=color,
        stroke_width=3,
        fill_color=color,
        fill_opacity=0.28,
    )
    text = Text(str(label), font="Menlo", font_size=font_size, color=WHITE)
    _scale_down_to(text, max_width=width - 0.18)
    text.move_to(box.get_center())
    return VGroup(box, text)


def make_callout(text, color=MUTED, max_width=3.1, font_size=20):
    position = None
    if not isinstance(color, str):
        position = color
        color = max_width if isinstance(max_width, str) else MUTED
        max_width = 3.1
    callout = Text(str(text), font="Menlo", font_size=font_size, color=color)
    _scale_down_to(callout, max_width=max_width)
    if position is not None:
        callout.move_to(position)
    return callout


def make_formula(expression="x = y", color=WHITE, scale=0.82):
    return MathTex(str(expression), color=color).scale(scale)


def make_flow_arrow():
    return Arrow(LEFT * 0.8, RIGHT * 0.8, color=MUTED, stroke_width=4, buff=0)


def make_reveal_diagram(main_core, callouts):
    if not callouts:
        callout_group = callout_stack(["Key visual", "Watch the relationship"])
    elif isinstance(callouts, (list, tuple)):
        callout_group = VGroup(*callouts).arrange(DOWN, aligned_edge=LEFT, buff=0.16)
    else:
        callout_group = callouts
    _scale_down_to(callout_group, max_width=2.45, max_height=1.7)
    _scale_down_to(main_core, max_width=3.8, max_height=2.0)
    return safe_center_layout([main_core, callout_group], direction=RIGHT, buff=0.5, max_width=6.8, max_height=2.35)


def make_compare_layout(left_core, right_core, left_label="Before", right_label="After"):
    return two_column_layout(left_core, right_core, left_label, right_label)


def make_stage_layout(core):
    return safe_center_layout(core, max_width=5.8, max_height=2.25, y=0.0)


def make_equation_layout(visual_core, formula):
    _scale_down_to(visual_core, max_width=3.3)
    _scale_down_to(formula, max_width=2.7)
    return safe_center_layout([visual_core, formula], direction=RIGHT, buff=0.62, max_width=6.8, max_height=2.35)


def make_flow_diagram(labels, colors=None):
    palette = colors or [PRIMARY_COLOR, ACCENT_COLOR, SUCCESS_COLOR, WARNING_COLOR]
    boxes = [
        make_labeled_box(label, color=palette[index % len(palette)], width=1.42, height=0.72, font_size=19)
        for index, label in enumerate(list(labels)[:4])
    ]
    pieces = []
    for index, box in enumerate(boxes):
        pieces.append(box)
        if index < len(boxes) - 1:
            pieces.append(make_flow_arrow().scale(0.55))
    return safe_center_layout(pieces, direction=RIGHT, buff=0.16, max_width=6.8, max_height=2.0, y=0.0)


def make_diagram_layout(core, labels):
    if not labels:
        labels = [make_callout("Key idea", color=ACCENT_COLOR)]
    label_group = VGroup(*labels).arrange(DOWN, aligned_edge=LEFT, buff=0.16)
    _scale_down_to(label_group, max_width=2.3)
    _scale_down_to(core, max_width=3.9)
    return safe_center_layout([core, label_group], direction=RIGHT, buff=0.5, max_width=6.8, max_height=2.35)


def make_axes_frame(x_range=(-3, 3, 1), y_range=(-2, 2, 1), width=4.8, height=2.5):
    axes = Axes(
        x_range=list(x_range),
        y_range=list(y_range),
        x_length=width,
        y_length=height,
        axis_config={
            "color": MUTED,
            "stroke_width": 2,
            "include_ticks": True,
            "include_tip": False,
        },
        tips=False,
    )
    axes.set_opacity(0.8)
    return axes


def make_right_angle_marker(corner=ORIGIN, size=0.28, color=WARNING_COLOR):
    a = Line(corner + RIGHT * size, corner + RIGHT * size + UP * size, color=color, stroke_width=4)
    b = Line(corner + RIGHT * size + UP * size, corner + UP * size, color=color, stroke_width=4)
    return VGroup(a, b)


def make_measure_brace(mobject, text, direction=DOWN, color=TEXT_COLOR):
    brace = Brace(mobject, direction=direction, color=color)
    label = Text(str(text), font="Menlo", font_size=18, color=color)
    label.next_to(brace, direction, buff=0.08)
    return VGroup(brace, label)


def fadeout_all(scene, run_time=0.5):
    if scene.mobjects:
        scene.play(FadeOut(Group(*scene.mobjects)), run_time=run_time)
`;

async function processSceneWithRepair(
  plan: CombinedPlan,
  scene: PlanScene,
  initialCode: SceneCode,
  artifactDir: string,
): Promise<RenderResult> {
  let currentCode = initialCode;
  let lastFailure = "";

  for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
    const attemptLabel = attempt === 0 ? "initial" : `repair_${attempt}`;
    logStep(`scene process start ${scene.id} attempt=${attemptLabel}`);

    const prepared = await prepareSceneSource(scene, currentCode, artifactDir, attempt);
    if (!prepared.success) {
      lastFailure = prepared.failure;
      logStep(`scene static/compile failed ${scene.id} attempt=${attemptLabel} error=${summarizeForLog(lastFailure)}`);
      if (attempt < MAX_REPAIR_ATTEMPTS) {
        currentCode = await requestSceneRepair(plan, scene, currentCode, lastFailure, artifactDir, attempt + 1);
        continue;
      }
      return failedSceneResult(scene, prepared.sourcePath, "static-or-compile", lastFailure, attempt + 1);
    }

    const renderResult = await renderScene({ scene, sourcePath: prepared.sourcePath }, artifactDir, attempt);
    renderResult.attempts = attempt + 1;
    renderResult.repaired = attempt > 0;
    if (renderResult.success) {
      logStep(`scene process done ${scene.id} attempt=${attemptLabel}`);
      return renderResult;
    }

    lastFailure = [
      renderResult.error,
      renderResult.stderr_tail,
      renderResult.frame_check?.failures.join("\n"),
    ]
      .filter(Boolean)
      .join("\n");
    logStep(`scene render/frame failed ${scene.id} attempt=${attemptLabel} error=${summarizeForLog(lastFailure)}`);
    if (attempt < MAX_REPAIR_ATTEMPTS) {
      currentCode = await requestSceneRepair(plan, scene, currentCode, lastFailure, artifactDir, attempt + 1);
      continue;
    }
    return renderResult;
  }

  return failedSceneResult(scene, path.join(artifactDir, `${scene.id}.py`), "repair-loop", lastFailure, MAX_REPAIR_ATTEMPTS + 1);
}

async function prepareSceneSource(
  scene: PlanScene,
  code: SceneCode,
  artifactDir: string,
  attempt: number,
): Promise<{ success: true; sourcePath: string } | { success: false; sourcePath: string; failure: string }> {
  const filename = `${scene.id}.py`;
  const sourcePath = path.join(artifactDir, filename);
  const attemptSuffix = attempt === 0 ? "initial" : `repair_${attempt}`;

  try {
    if (code.class_name !== scene.class_name) {
      throw new Error(`Class mismatch: expected ${scene.class_name}, got ${code.class_name}`);
    }

    const rawCode = stripCodeFence(code.code).trim();
    await writeFile(path.join(artifactDir, `${scene.id}.${attemptSuffix}.raw.py`), rawCode + "\n", "utf8");
    const cleanedCode = normalizeGeneratedManimCode(rawCode) + "\n";
    await writeFile(path.join(artifactDir, `${scene.id}.${attemptSuffix}.py`), cleanedCode, "utf8");
    runStaticSafetyChecks(cleanedCode, scene.class_name, filename);
    await writeFile(sourcePath, cleanedCode, "utf8");

    const compileResult = await runCommand("uv", ["run", "python", "-m", "py_compile", sourcePath], {
      cwd: ROOT,
      timeoutMs: 30_000,
    });
    if (compileResult.exitCode !== 0 || compileResult.timedOut) {
      throw new Error(
        `Python compile failed for ${filename}\n${compileResult.stderr || compileResult.stdout}`,
      );
    }
    return { success: true, sourcePath };
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    return { success: false, sourcePath, failure };
  }
}

async function requestSceneRepair(
  plan: CombinedPlan,
  scene: PlanScene,
  currentCode: SceneCode,
  failure: string,
  artifactDir: string,
  repairAttempt: number,
): Promise<SceneCode> {
  logStep(`repair start ${scene.id} attempt=${repairAttempt}`);
  await writeFile(
    path.join(artifactDir, `${scene.id}.repair_${repairAttempt}.failure.txt`),
    failure + "\n",
    "utf8",
  );
  const repaired = await repairSceneCode(plan, scene, stripCodeFence(currentCode.code).trim(), failure, repairAttempt);
  logStep(`repair done ${scene.id} attempt=${repairAttempt}`);
  return repaired;
}

function failedSceneResult(
  scene: PlanScene,
  sourcePath: string,
  command: string,
  failure: string,
  attempts: number,
): RenderResult {
  return {
    scene_id: scene.id,
    class_name: scene.class_name,
    command,
    elapsed_ms: 0,
    source_path: sourcePath,
    attempts,
    repaired: attempts > 1,
    success: false,
    error: failure,
    stderr_tail: tail(failure, 4000),
  };
}

async function renderScene(
  sceneFile: { scene: PlanScene; sourcePath: string },
  artifactDir: string,
  attempt = 0,
): Promise<RenderResult> {
  const attemptSuffix = attempt === 0 ? "initial" : `repair_${attempt}`;
  const mediaDir = path.join(artifactDir, "media", `${sceneFile.scene.id}_${attemptSuffix}`);
  await mkdir(mediaDir, { recursive: true });
  const args = [
    "run",
    "manim",
    "-ql",
    sceneFile.sourcePath,
    sceneFile.scene.class_name,
    "--media_dir",
    mediaDir,
  ];
  const result = await runCommand("uv", args, {
    cwd: ROOT,
    timeoutMs: RENDER_TIMEOUT_MS,
  });
  logStep(
    `render done ${sceneFile.scene.id} exit=${result.exitCode} timed_out=${result.timedOut} elapsed_ms=${result.elapsedMs}`,
  );
  const renderLogPath = path.join(artifactDir, `${sceneFile.scene.id}.${attemptSuffix}.render.log`);
  await writeFile(
    renderLogPath,
    `$ ${result.command}\n\n[stdout]\n${result.stdout}\n\n[stderr]\n${result.stderr}`,
    "utf8",
  );

  const base: RenderResult = {
    scene_id: sceneFile.scene.id,
    class_name: sceneFile.scene.class_name,
    command: result.command,
    elapsed_ms: result.elapsedMs,
    source_path: sceneFile.sourcePath,
    success: false,
  };

  if (result.exitCode !== 0 || result.timedOut) {
    return {
      ...base,
      error: result.timedOut ? "Render timed out" : `Render exited ${result.exitCode}`,
      stderr_tail: tail(result.stderr || result.stdout, 4000),
    };
  }

  const rendered = await findRenderedSceneMp4(mediaDir, sceneFile.scene.class_name);
  if (!rendered) {
    return {
      ...base,
      error: "Render completed but no final scene MP4 was found",
      stderr_tail: tail(result.stderr || result.stdout, 4000),
    };
  }
  const outputPath = path.join(artifactDir, `${sceneFile.scene.id}.mp4`);
  await copyFile(rendered, outputPath);
  const durationInfo = await padSceneToTargetDuration(
    outputPath,
    sceneFile.scene.duration_sec,
    artifactDir,
    sceneFile.scene.id,
    attemptSuffix,
  );
  logStep(`frame check start ${sceneFile.scene.id}`);
  const frameCheck = await checkSafeFrameBounds(outputPath, sceneFile.scene.id, artifactDir);
  logStep(
    `frame check done ${sceneFile.scene.id} success=${frameCheck.success} checked_frames=${frameCheck.checked_frames}`,
  );
  if (!frameCheck.success) {
    return {
      ...base,
      output_path: outputPath,
      frame_check: frameCheck,
      duration_sec: durationInfo.durationSec,
      target_duration_sec: sceneFile.scene.duration_sec,
      padded_by_sec: durationInfo.paddedBySec,
      error: frameCheck.error ?? "Frame edge check failed",
      stderr_tail: frameCheck.failures.join("\n"),
    };
  }
  return {
    ...base,
    output_path: outputPath,
    frame_check: frameCheck,
    duration_sec: durationInfo.durationSec,
    target_duration_sec: sceneFile.scene.duration_sec,
    padded_by_sec: durationInfo.paddedBySec,
    success: true,
  };
}

async function padSceneToTargetDuration(
  videoPath: string,
  targetDurationSec: number,
  artifactDir: string,
  sceneId: string,
  attemptSuffix: string,
): Promise<{ durationSec: number; paddedBySec: number }> {
  const initialDuration = await getVideoDurationSec(videoPath);
  if (!Number.isFinite(initialDuration) || Math.abs(initialDuration - targetDurationSec) <= 0.25) {
    return { durationSec: initialDuration, paddedBySec: 0 };
  }

  const stretchFactor = targetDurationSec / initialDuration;
  const durationDeltaSec = targetDurationSec - initialDuration;
  const paddedPath = path.join(artifactDir, `${sceneId}.${attemptSuffix}.duration-normalized.mp4`);
  const videoFilter =
    initialDuration < targetDurationSec
      ? `tpad=stop_mode=clone:stop_duration=${durationDeltaSec.toFixed(3)}`
      : `setpts=${stretchFactor.toFixed(6)}*PTS`;
  logStep(
    `duration normalize start ${sceneId} from=${initialDuration.toFixed(2)}s target=${targetDurationSec.toFixed(2)}s mode=${initialDuration < targetDurationSec ? "hold-final-frame" : "speed-up"} factor=${stretchFactor.toFixed(2)}x`,
  );
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-i",
      videoPath,
      "-vf",
      videoFilter,
      "-an",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      paddedPath,
    ],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  await writeFile(
    path.join(artifactDir, `${sceneId}.${attemptSuffix}.duration-normalize.log`),
    `$ ${result.command}\n\n[stdout]\n${result.stdout}\n\n[stderr]\n${result.stderr}`,
    "utf8",
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Duration normalization failed for ${sceneId}\n${result.stderr || result.stdout}`);
  }
  await copyFile(paddedPath, videoPath);
  const finalDuration = await getVideoDurationSec(videoPath);
  logStep(`duration normalize done ${sceneId} duration=${finalDuration.toFixed(2)}s`);
  return { durationSec: finalDuration, paddedBySec: durationDeltaSec };
}

async function getVideoDurationSec(videoPath: string): Promise<number> {
  const result = await runCommand(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nokey=1:noprint_wrappers=1",
      videoPath,
    ],
    { cwd: ROOT, timeoutMs: 10_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Could not read video duration for ${videoPath}\n${result.stderr || result.stdout}`);
  }
  return Number.parseFloat(result.stdout.trim());
}

async function checkSafeFrameBounds(
  videoPath: string,
  sceneId: string,
  artifactDir: string,
): Promise<FrameCheckResult> {
  const framesDir = path.join(artifactDir, "frame_checks", sceneId);
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });
  const extract = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-i",
      videoPath,
      "-vf",
      "fps=2,scale=854:480",
      path.join(framesDir, "frame_%03d.png"),
    ],
    { cwd: ROOT, timeoutMs: 20_000 },
  );
  if (extract.exitCode !== 0 || extract.timedOut) {
    return {
      command: extract.command,
      success: false,
      checked_frames: 0,
      failures: [tail(extract.stderr || extract.stdout, 2000)],
      error: extract.timedOut ? "frame extraction timed out" : `frame extraction exited ${extract.exitCode}`,
    };
  }
  const analysis = await runCommand(
    "uv",
    [
      "run",
      "python",
      "-c",
      SAFE_FRAME_PYTHON,
      framesDir,
    ],
    { cwd: ROOT, timeoutMs: 20_000 },
  );
  if (analysis.exitCode !== 0 || analysis.timedOut) {
    return {
      command: `${extract.command} && ${analysis.command}`,
      success: false,
      checked_frames: 0,
      failures: [tail(analysis.stderr || analysis.stdout, 2000)],
      error: analysis.timedOut ? "safe-frame analysis timed out" : `safe-frame analysis exited ${analysis.exitCode}`,
    };
  }
  const parsed = JSON.parse(analysis.stdout) as {
    checked_frames: number;
    failures: string[];
    quality?: FrameCheckResult["quality"];
  };
  return {
    command: `${extract.command} && ${analysis.command}`,
    success: parsed.failures.length === 0,
    checked_frames: parsed.checked_frames,
    failures: parsed.failures,
    quality: parsed.quality,
    error:
      parsed.failures.length > 0
        ? "Detected frame safety or visual quality failure"
        : undefined,
  };
}

const SAFE_FRAME_PYTHON = String.raw`
import json
import sys
from pathlib import Path
from PIL import Image

frames_dir = Path(sys.argv[1])
failures = []
checked = 0
ratios = []
contrasts = []
active_frames = 0

# Ignore the top title band and bottom subtitle band. The main diagram should
# stay inside this center area with margins.
safe_left = 18
safe_right = 854 - 18
safe_top = 66
safe_bottom = 480 - 86
threshold = 38
quality_threshold = 48

for frame in sorted(frames_dir.glob("frame_*.png")):
    checked += 1
    img = Image.open(frame).convert("RGB")
    bg = img.getpixel((0, 0))
    center_pixels = 0
    center_foreground = 0
    center_delta_sum = 0

    def foreground_count(x0, y0, x1, y1):
        count = 0
        for y in range(max(0, y0), min(img.height, y1)):
            for x in range(max(0, x0), min(img.width, x1)):
                r, g, b = img.getpixel((x, y))
                if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > threshold:
                    count += 1
        return count

    bands = {
        "left": foreground_count(0, safe_top, safe_left, safe_bottom),
        "right": foreground_count(safe_right, safe_top, img.width, safe_bottom),
        "top": foreground_count(safe_left, safe_top - 8, safe_right, safe_top),
        "bottom": foreground_count(safe_left, safe_bottom, safe_right, safe_bottom + 8),
    }
    bad = {name: count for name, count in bands.items() if count > 200}
    if bad:
        failures.append(f"{frame.name}: {bad}")

    for y in range(safe_top + 10, safe_bottom - 10):
        for x in range(safe_left + 10, safe_right - 10):
            center_pixels += 1
            r, g, b = img.getpixel((x, y))
            delta = abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])
            if delta > quality_threshold:
                center_foreground += 1
                center_delta_sum += delta

    ratio = center_foreground / max(1, center_pixels)
    contrast = center_delta_sum / max(1, center_foreground)
    ratios.append(ratio)
    contrasts.append(contrast)
    if ratio > 0.008:
        active_frames += 1

avg_ratio = sum(ratios) / max(1, len(ratios))
max_ratio = max(ratios) if ratios else 0
avg_contrast = sum(contrasts) / max(1, len(contrasts))
active_ratio = active_frames / max(1, checked)

if checked > 0 and active_ratio < 0.45:
    failures.append(f"visual_quality: too many sparse frames active_frame_ratio={active_ratio:.2f}")
if checked > 0 and max_ratio < 0.006:
    failures.append(f"visual_quality: center diagram too sparse max_center_foreground_ratio={max_ratio:.3f}")
if checked > 0 and avg_contrast < 76:
    failures.append(f"visual_quality: low contrast avg_center_contrast={avg_contrast:.1f}")

print(json.dumps({
    "checked_frames": checked,
    "failures": failures[:20],
    "quality": {
        "avg_center_foreground_ratio": round(avg_ratio, 4),
        "max_center_foreground_ratio": round(max_ratio, 4),
        "avg_center_contrast": round(avg_contrast, 1),
        "active_frame_ratio": round(active_ratio, 3),
    },
}))
`;

async function stitchScenes(renderResults: RenderResult[], artifactDir: string): Promise<string> {
  const sorted = [...renderResults].sort((a, b) => a.scene_id.localeCompare(b.scene_id));
  const concatPath = path.join(artifactDir, "concat.txt");
  const scenePaths = sorted.map((result) => {
    if (!result.output_path) throw new Error(`Missing output_path for ${result.scene_id}`);
    return result.output_path;
  });
  const concatBody = scenePaths.map((scenePath) => `file '${scenePath.replaceAll("'", "'\\''")}'`).join("\n");
  await writeFile(concatPath, concatBody + "\n", "utf8");

  const finalPath = path.join(artifactDir, "final_silent.mp4");
  const inputs = scenePaths.flatMap((scenePath) => ["-i", scenePath]);
  const resetFilters = scenePaths
    .map((_, index) => `[${index}:v]setpts=PTS-STARTPTS,fps=15[v${index}]`)
    .join(";");
  const concatInputs = scenePaths.map((_, index) => `[v${index}]`).join("");
  const filterComplex = `${resetFilters};${concatInputs}concat=n=${scenePaths.length}:v=1:a=0[v]`;
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[v]",
      "-an",
      "-r",
      "15",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      finalPath,
    ],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  await writeFile(
    path.join(artifactDir, "stitch.log"),
    `$ ${result.command}\n\n[stdout]\n${result.stdout}\n\n[stderr]\n${result.stderr}`,
    "utf8",
  );
  if (result.exitCode !== 0) {
    throw new Error(`FFmpeg stitch failed\n${result.stderr || result.stdout}`);
  }
  return finalPath;
}

async function findRenderedSceneMp4(dir: string, className: string): Promise<string | undefined> {
  const files = await walk(dir);
  const candidates = files.filter(
    (file) => file.endsWith(`${className}.mp4`) && !file.includes("partial_movie_files"),
  );
  if (candidates.length > 0) return candidates[0];
  return files.find((file) => file.endsWith(".mp4") && !file.includes("partial_movie_files"));
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await walk(fullPath)));
    } else {
      result.push(fullPath);
    }
  }
  return result;
}

async function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
): Promise<CommandResult> {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      resolve({
        command: [command, ...args].join(" "),
        exitCode,
        stdout,
        stderr,
        elapsedMs: elapsed(startedAt),
        timedOut,
      });
    });
  });
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  async function runNext() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]!);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, runNext));
  return results;
}

async function measure<T>(metrics: StepMetric[], name: string, fn: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  logStep(`${name} start`);
  try {
    return await fn();
  } finally {
    const elapsedMs = elapsed(startedAt);
    metrics.push({ name, elapsed_ms: elapsedMs });
    logStep(`${name} done elapsed_ms=${elapsedMs}`);
  }
}

async function writeJson(filePath: string, value: unknown) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function copyFile(source: string, target: string) {
  const contents = await readFile(source);
  await writeFile(target, contents);
}

function stripCodeFence(value: string): string {
  return value
    .replace(/^```(?:json|python|py)?\s*/i, "")
    .replace(/\s*```$/i, "");
}

function elapsed(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

function tail(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : value.slice(value.length - maxChars);
}

function escapeForPrompt(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "video";
}

function logStep(message: string) {
  const elapsedSeconds = ((performance.now() - SCRIPT_STARTED_AT) / 1000).toFixed(1).padStart(6, " ");
  console.log(`[+${elapsedSeconds}s] ${message}`);
}

function summarizeForLog(value: string) {
  return value.replace(/\s+/g, " ").slice(0, 240);
}

main();
