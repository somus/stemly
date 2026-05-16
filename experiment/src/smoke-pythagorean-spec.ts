import "dotenv/config";

import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

type SceneTemplate =
  | "concept_intro"
  | "process_flow"
  | "compare_layout"
  | "cause_effect"
  | "part_to_whole"
  | "graph_explainer"
  | "moving_dot_graph"
  | "equation_transform"
  | "number_line_tracker"
  | "angle_geometry"
  | "table_matrix"
  | "stepwise_proof"
  | "timeline"
  | "bar_comparison"
  | "layered_diagram"
  | "network_map"
  | "cycle_loop"
  | "force_vector"
  | "supply_demand_graph"
  | "triangle_intro"
  | "area_squares"
  | "equation_summary";

type AnimationRecipe =
  | "focus_reveal"
  | "staggered_build"
  | "trace_path"
  | "vector_push"
  | "equation_emphasis"
  | "equation_transform"
  | "curve_sweep"
  | "moving_trace"
  | "number_line_trace"
  | "angle_highlight"
  | "table_reveal"
  | "proof_build"
  | "timeline_build"
  | "bar_grow"
  | "layer_reveal"
  | "network_trace"
  | "intersection_reveal"
  | "cycle_trace"
  | "part_assembly"
  | "pulse_compare";

type TemplateData = {
  markers?: string[];
  events?: string[];
  categories?: Array<{ label?: string; value?: string }>;
  layers?: string[];
  nodes?: string[];
  edges?: Array<{ from?: string; to?: string; label?: string }>;
  rows?: string[];
  columns?: string[];
  statements?: string[];
  parts?: string[];
};

type SceneSpec = {
  id: string;
  class_name: string;
  title: string;
  narration: string;
  template: SceneTemplate;
  animation_recipe?: AnimationRecipe;
  duration_sec: number;
  labels: {
    headline?: string;
    focus?: string;
    takeaway?: string;
    cause?: string;
    effect?: string;
    whole?: string;
    x_axis?: string;
    y_axis?: string;
    left_label?: string;
    right_label?: string;
    object_label?: string;
    force_label?: string;
    mass_label?: string;
    acceleration_label?: string;
    supply_label?: string;
    demand_label?: string;
    equilibrium_label?: string;
    leg_a?: string;
    leg_b?: string;
    hypotenuse?: string;
    area_a?: string;
    area_b?: string;
    area_c?: string;
    formula?: string;
  };
  terms?: string[];
  steps?: string[];
  parts?: string[];
  graph_points?: string[];
  left_items?: string[];
  right_items?: string[];
  trend?: "up" | "down" | "flat";
  data?: TemplateData;
  beats: string[];
};

type VideoSpec = {
  topic: string;
  scenes: SceneSpec[];
};

type CommandResult = {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  timedOut: boolean;
};

type RenderedScene = {
  scene_id: string;
  output_path: string;
};

type VisualQaFrame = {
  timestamp_sec: number;
  scene_id: string;
  frame_path: string;
  width: number;
  height: number;
  trim_width: number;
  trim_height: number;
  trim_x: number;
  trim_y: number;
  content_coverage: number;
  center_content_coverage: number;
  main_content_coverage: number;
  center_touches_edge: boolean;
  touches_edge: boolean;
  looks_sparse: boolean;
  looks_tiny: boolean;
};

type VisualQa = {
  frames: VisualQaFrame[];
  average_content_coverage: number;
  average_center_content_coverage: number;
  average_main_content_coverage: number;
  min_content_coverage: number;
  max_content_coverage: number;
  edge_touch_count: number;
  center_edge_touch_count: number;
  sparse_frame_count: number;
  tiny_frame_count: number;
  warnings: string[];
};

const ROOT = process.cwd();
const GEMINI_API_URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview";
const SPEC_TIMEOUT_MS = Number.parseInt(process.env.SPEC_TIMEOUT_MS || "45000", 10);
const REPAIR_ON_QA_FAILURE = process.env.REPAIR_ON_QA_FAILURE !== "false";
const REPAIR_ON_RENDER_FAILURE = process.env.REPAIR_ON_RENDER_FAILURE !== "false";
const VIDEO_PROMPT =
  process.env.VIDEO_PROMPT ||
  "Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.";
const SCRIPT_STARTED_AT = performance.now();

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing from .env");

  const startedAt = performance.now();
  const artifactDir = path.join(
    ROOT,
    "artifacts",
    `spec-${slugify(VIDEO_PROMPT)}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await mkdir(artifactDir, { recursive: true });
  await writeFile(path.join(artifactDir, "prompt.txt"), VIDEO_PROMPT, "utf8");
  await writeFile(path.join(artifactDir, "scene_helpers.py"), SCENE_HELPERS_PY, "utf8");

  logStep(`structured spec smoke start model=${getGeminiModel()} spec_timeout_ms=${SPEC_TIMEOUT_MS}`);
  logStep(`artifact_dir=${artifactDir}`);

  const specStart = performance.now();
  const spec = normalizeSpecShape(await generateSpec());
  await writeJson(path.join(artifactDir, "raw_scene_spec.json"), spec);
  validateSpec(spec);
  await writeJson(path.join(artifactDir, "scene_spec.json"), spec);
  const specElapsedMs = elapsed(specStart);
  logStep(`spec done elapsed_ms=${specElapsedMs}`);

  const codeStart = performance.now();
  await writeSceneSources(spec.scenes, artifactDir);
  const codeElapsedMs = elapsed(codeStart);
  logStep(`template codegen done elapsed_ms=${codeElapsedMs}`);

  const renderStart = performance.now();
  const renderResult = await renderScenesWithRepair(spec, artifactDir);
  let renderedScenes = renderResult.renderedScenes;
  const renderElapsedMs = elapsed(renderStart);
  logStep(`parallel render done elapsed_ms=${renderElapsedMs}`);

  const stitchStart = performance.now();
  let finalPath = await stitchScenes(renderedScenes, artifactDir);
  let stitchElapsedMs = elapsed(stitchStart);
  const contactSheetStart = performance.now();
  let contactSheetPath = await createContactSheet(finalPath, artifactDir);
  let contactSheetElapsedMs = elapsed(contactSheetStart);
  let finalDuration = await getVideoDurationSec(finalPath);
  const visualQaStart = performance.now();
  let visualQa = await createVisualQa(finalPath, artifactDir, finalDuration);
  let visualQaElapsedMs = elapsed(visualQaStart);
  await writeJson(path.join(artifactDir, "visual_qa.json"), visualQa);
  let repairElapsedMs = 0;
  let repairedSceneIds: string[] = [];
  if (REPAIR_ON_QA_FAILURE && visualQa.warnings.length > 0) {
    const repairStart = performance.now();
    const repairResult = await repairScenesFromQa(spec, visualQa, renderedScenes, artifactDir);
    repairElapsedMs = elapsed(repairStart);
    if (repairResult.repairedSceneIds.length > 0) {
      repairedSceneIds = repairResult.repairedSceneIds;
      renderedScenes = repairResult.renderedScenes;
      finalPath = await stitchScenes(renderedScenes, artifactDir);
      contactSheetPath = await createContactSheet(finalPath, artifactDir);
      finalDuration = await getVideoDurationSec(finalPath);
      const repairedQaStart = performance.now();
      visualQa = await createVisualQa(finalPath, artifactDir, finalDuration);
      visualQaElapsedMs += elapsed(repairedQaStart);
      await writeJson(path.join(artifactDir, "scene_spec.json"), spec);
      await writeJson(path.join(artifactDir, "visual_qa.json"), visualQa);
      logStep(`qa repair done scenes=${repairedSceneIds.join(",")} elapsed_ms=${repairElapsedMs}`);
    }
  }

  await writeJson(path.join(artifactDir, "metrics.json"), {
    total_elapsed_ms: elapsed(startedAt),
    spec_elapsed_ms: specElapsedMs,
    template_codegen_elapsed_ms: codeElapsedMs,
    parallel_render_elapsed_ms: renderElapsedMs,
    stitch_elapsed_ms: stitchElapsedMs,
    contact_sheet_elapsed_ms: contactSheetElapsedMs,
    visual_qa_elapsed_ms: visualQaElapsedMs,
    repair_elapsed_ms: repairElapsedMs,
    repaired_scene_ids: repairedSceneIds,
    render_repair_elapsed_ms: renderResult.repairElapsedMs,
    render_repaired_scene_ids: renderResult.repairedSceneIds,
    final_duration_sec: finalDuration,
    model: getGeminiModel(),
    final_video: finalPath,
    contact_sheet: contactSheetPath,
    visual_qa: path.join(artifactDir, "visual_qa.json"),
  });

  console.log(`Structured spec smoke passed in ${(elapsed(startedAt) / 1000).toFixed(2)}s`);
  console.log(`Artifacts: ${artifactDir}`);
  console.log(`Final video: ${finalPath}`);
  console.log(`Contact sheet: ${contactSheetPath}`);
  console.log(`Visual QA: ${path.join(artifactDir, "visual_qa.json")}`);
}

function normalizeSpecShape(value: unknown): VideoSpec {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate && typeof candidate === "object") return candidate as VideoSpec;
  throw new Error("Spec response is not an object");
}

function getGeminiModel() {
  return process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
}

async function generateSpec(): Promise<VideoSpec> {
  const response = await callGeminiJson([
    {
      role: "user",
      content: `Create a structured scene spec for a 30-second Manim explainer.

Request:
${VIDEO_PROMPT}

Return strict JSON only. No markdown.

Rules:
- Exactly 3 scenes.
- Use ids scene_001, scene_002, scene_003 and classes Scene001, Scene002, Scene003.
- Choose exactly 3 templates from this catalog:
  - concept_intro: introduce a topic with one central idea and 2-3 compact terms.
  - process_flow: show 3-4 ordered steps connected left to right.
  - compare_layout: compare two states, causes, views, or categories.
  - cause_effect: show one cause leading to one effect, with 2-3 supporting factors.
  - part_to_whole: show 3-4 parts combining into one whole idea/system.
  - graph_explainer: show a simple trend line or curve with x/y axis labels and a takeaway.
  - moving_dot_graph: show a dot moving along a path or curve while a trace follows it.
  - equation_transform: show a formula changing from one form to another with matching symbols.
  - number_line_tracker: show positions, movement, addition/subtraction, or comparison on a number line.
  - angle_geometry: show two rays, an angle arc, angle labels, or triangle/geometry angle reasoning.
  - table_matrix: show a compact table, grid, matrix, or organized rows/columns of information.
  - stepwise_proof: show a proof or logical argument as 3-4 ordered statements with a highlighted conclusion.
  - timeline: show 3-4 events, stages, eras, or milestones arranged chronologically.
  - bar_comparison: show 3 categories as bars for magnitude, ranking, quantity, or relative comparison.
  - layered_diagram: show nested layers, stacked levels, hierarchy, inside/outside, or composition.
  - network_map: show 4 connected ideas, actors, components, or system nodes with relationships.
  - cycle_loop: show 3-4 recurring steps arranged as a loop with arrows.
  - force_vector: show a physical object with force and acceleration vectors.
  - supply_demand_graph: show supply and demand curves meeting at equilibrium.
  - triangle_intro: only for right-triangle/Pythagorean explanations.
  - area_squares: only for Pythagorean/area-square explanations.
  - equation_summary: for math formula summaries or final compact rule.
- For each scene, choose one animation_recipe from this catalog:
  - focus_reveal: central idea appears first, supporting terms orbit/fade in around it.
  - staggered_build: elements appear in a clear ordered sequence.
  - trace_path: trace an arrow, curve, loop, or geometric path.
  - vector_push: force/vector motion with object emphasis.
  - equation_emphasis: formula appears, parts pulse, and meaning labels follow.
  - equation_transform: one formula transforms into another while shared symbols are matched.
  - curve_sweep: axes appear, then a curve is drawn with highlighted takeaway.
  - moving_trace: a dot moves along a line or curve while its path is traced.
  - number_line_trace: ticks appear, then a marker moves along the number line.
  - angle_highlight: rays appear, then the angle arc and labels are highlighted.
  - table_reveal: table rows/columns appear in order, then the key cell/row is emphasized.
  - proof_build: proof statements appear in order, then the conclusion is emphasized.
  - timeline_build: milestones appear left to right and the final state is emphasized.
  - bar_grow: bars grow from a baseline and the largest or key bar is emphasized.
  - layer_reveal: layers appear in sequence and the key layer is emphasized.
  - network_trace: nodes appear, then relationship links are traced.
  - intersection_reveal: two curves/lines appear and their meeting point is highlighted.
  - cycle_trace: cycle nodes appear while loop arrows trace around.
  - part_assembly: small parts assemble into a larger system.
  - pulse_compare: two panels or states alternate emphasis.
- If the topic is Pythagorean theorem, prefer triangle_intro, area_squares, equation_summary.
- If the topic asks to derive, rearrange, simplify, expand, factor, transform, or compare formulas, use equation_transform for one scene.
- If the topic asks for a proof, theorem reasoning, logical steps, why something is true, or a derivation explanation, use stepwise_proof for one scene.
- If the topic is non-math, prefer concept_intro, process_flow, compare_layout, cause_effect, or part_to_whole.
- If the topic is a natural cycle, feedback loop, repeated process, lifecycle, or closed system, use cycle_loop for one scene.
- If the topic is force, motion, velocity, acceleration, Newton's laws, or mechanics, use force_vector for one scene.
- If the topic is markets, prices, supply, demand, shortage, surplus, or economics, use supply_demand_graph for one scene.
- If the topic asks for a moving point, tracing path, progress bar, live graph marker, or value changing along a curve, use moving_dot_graph for one scene.
- If the topic asks about fractions, decimals, integers, negative numbers, addition, subtraction, distance, or comparing values on a line, use number_line_tracker for one scene.
- If the topic asks about angles, degrees, rays, rotation, polygons, triangle angles, or geometry angle relationships, use angle_geometry for one scene.
- If the topic asks to organize facts, compare categories, show data, matrices, rows/columns, multiplication grids, or classification, use table_matrix for one scene.
- If the topic asks about history, sequence over time, evolution, stages, lifecycle milestones, roadmap, or chronology, use timeline for one scene.
- If the topic asks to compare sizes, amounts, counts, rankings, metrics, percentages, or "more vs less", use bar_comparison for one scene.
- If the topic asks about layers, levels, hierarchy, Earth's structure, atmosphere, stack, nested systems, or composition, use layered_diagram for one scene.
- If the topic asks about systems, ecosystems, networks, dependencies, influence, communication, or connected components, use network_map for one scene.
- If the topic involves growth, change over time, rates, supply/demand, temperature, population, money, or trends, use graph_explainer for one scene.
- For cause_effect, put supporting factors in terms.
- For process_flow, put ordered labels in steps.
- For part_to_whole, put component labels in parts.
- For graph_explainer, set trend to "up", "down", or "flat" based on the y-axis behavior.
- For equation_transform, labels.formula is the start formula, labels.takeaway is the target formula when a target form exists, and terms are short operation labels such as "Divide by m", "Cancel m", "Isolate a". Do not put animation instructions in terms.
- For number_line_tracker, put compact marker labels or movement steps in steps.
- For angle_geometry, put angle facts or labels in terms and use labels.takeaway for the key angle idea.
- For table_matrix, put row labels in left_items and values or column labels in right_items.
- For stepwise_proof, put proof statements in steps and the conclusion in labels.takeaway.
- For timeline, put chronological event labels in steps.
- For bar_comparison, put category labels in left_items and short value labels in right_items.
- For layered_diagram, put layer labels in parts from outside/top to inside/bottom and use labels.takeaway for the highlighted layer.
- For network_map, put node labels in terms and relationship labels or key links in steps.
- For equation_summary, put variable meanings or formula components in terms, not animation instructions.
- Also fill the optional data object for templates when applicable:
  - number_line_tracker: data.markers = compact ordered labels such as ["Start at 2", "Move left 3", "Land on -1"].
  - timeline: data.events = chronological event labels.
  - bar_comparison: data.categories = [{"label":"Solar","value":"low"}, {"label":"Wind","value":"medium"}, {"label":"Hydro","value":"high"}].
  - layered_diagram: data.layers = layer labels from outside/top to inside/bottom.
  - network_map: data.nodes = node labels and data.edges = [{"from":"Producer","to":"Consumer","label":"energy"}].
  - table_matrix: data.rows and data.columns are compact row/column labels.
  - stepwise_proof: data.statements = ordered proof statements.
  - part_to_whole: data.parts = component labels.
- Match recipe to template where possible: force_vector uses vector_push, supply_demand_graph uses intersection_reveal, cycle_loop uses cycle_trace, moving_dot_graph uses moving_trace, number_line_tracker uses number_line_trace, angle_geometry uses angle_highlight, table_matrix uses table_reveal, stepwise_proof uses proof_build, timeline uses timeline_build, bar_comparison uses bar_grow, layered_diagram uses layer_reveal, network_map uses network_trace, graph_explainer uses curve_sweep, equation_transform uses equation_transform, equation_summary uses equation_emphasis, part_to_whole uses part_assembly.
- Arrows/connectors must represent relationships only. Do not ask for arrows through text, through nodes, or across unrelated labels.
- Prefer compact labels that fit inside nodes. Use 1-2 words for node labels and 2-3 words for callouts.
- Formulas must be LaTeX-safe ASCII, for example "F = m \\cdot a" or "a^2 + b^2 = c^2".
- Each duration_sec is 10.
- Narration is one short subtitle sentence, 12-18 words.
- Keep labels compact. Use 1-3 words per visible label.
- Do not include code.

JSON shape:
{
  "topic": string,
  "scenes": [
    {
      "id": string,
      "class_name": string,
      "title": string,
      "narration": string,
      "template": "concept_intro | process_flow | compare_layout | cause_effect | part_to_whole | graph_explainer | moving_dot_graph | equation_transform | number_line_tracker | angle_geometry | table_matrix | stepwise_proof | timeline | bar_comparison | layered_diagram | network_map | cycle_loop | force_vector | supply_demand_graph | triangle_intro | area_squares | equation_summary",
      "animation_recipe": "focus_reveal | staggered_build | trace_path | vector_push | equation_emphasis | equation_transform | curve_sweep | moving_trace | number_line_trace | angle_highlight | table_reveal | proof_build | timeline_build | bar_grow | layer_reveal | network_trace | intersection_reveal | cycle_trace | part_assembly | pulse_compare",
      "duration_sec": 10,
      "labels": {
        "headline": string,
        "focus": string,
        "takeaway": string,
        "cause": string,
        "effect": string,
        "whole": string,
        "x_axis": string,
        "y_axis": string,
        "left_label": string,
        "right_label": string,
        "object_label": string,
        "force_label": string,
        "mass_label": string,
        "acceleration_label": string,
        "supply_label": string,
        "demand_label": string,
        "equilibrium_label": string,
        "leg_a": string,
        "leg_b": string,
        "hypotenuse": string,
        "area_a": string,
        "area_b": string,
        "area_c": string,
        "formula": string
      },
      "terms": [string, string, string],
      "steps": [string, string, string],
      "parts": [string, string, string],
      "graph_points": [string, string, string],
      "left_items": [string, string],
      "right_items": [string, string],
      "trend": "up | down | flat",
      "data": {
        "markers": [string, string, string],
        "events": [string, string, string],
        "categories": [{"label": string, "value": string}],
        "layers": [string, string, string],
        "nodes": [string, string, string],
        "edges": [{"from": string, "to": string, "label": string}],
        "rows": [string, string, string],
        "columns": [string, string, string],
        "statements": [string, string, string],
        "parts": [string, string, string]
      },
      "beats": [string, string, string]
    }
  ]
}`,
    },
  ]);
  return response as VideoSpec;
}

async function callGeminiJson(messages: Array<{ role: "user"; content: string }>): Promise<unknown> {
  let lastError = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SPEC_TIMEOUT_MS);
    const startedAt = performance.now();
    try {
      logStep(`spec llm request start attempt=${attempt}`);
      const response = await fetch(
        `${GEMINI_API_URL_BASE}/${encodeURIComponent(getGeminiModel())}:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: messages.map((message) => ({
              role: "user",
              parts: [{ text: message.content }],
            })),
            generationConfig: {
              temperature: 0.15,
              responseMimeType: "application/json",
              thinkingConfig: { thinkingLevel: process.env.GEMINI_THINKING_LEVEL || "low" },
            },
          }),
        },
      );
      const text = await response.text();
      if (!response.ok) throw new Error(`Gemini request failed: HTTP ${response.status}\n${text}`);
      const body = JSON.parse(text) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      const content = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("");
      if (!content) throw new Error(`Gemini response did not include text content\n${text}`);
      logStep(`spec llm request done attempt=${attempt} elapsed_ms=${elapsed(startedAt)}`);
      return parseJsonObject(content);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      logStep(`spec llm request failed attempt=${attempt} error=${lastError.slice(0, 180)}`);
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1_500));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(lastError);
}

function validateSpec(spec: VideoSpec) {
  const allowedTemplates = new Set<SceneTemplate>([
    "concept_intro",
    "process_flow",
    "compare_layout",
    "cause_effect",
    "part_to_whole",
    "graph_explainer",
    "moving_dot_graph",
    "equation_transform",
    "number_line_tracker",
    "angle_geometry",
    "table_matrix",
    "stepwise_proof",
    "timeline",
    "bar_comparison",
    "layered_diagram",
    "network_map",
    "cycle_loop",
    "force_vector",
    "supply_demand_graph",
    "triangle_intro",
    "area_squares",
    "equation_summary",
  ]);
  const allowedRecipes = new Set<AnimationRecipe>([
    "focus_reveal",
    "staggered_build",
    "trace_path",
    "vector_push",
    "equation_emphasis",
    "equation_transform",
    "curve_sweep",
    "moving_trace",
    "number_line_trace",
    "angle_highlight",
    "table_reveal",
    "proof_build",
    "timeline_build",
    "bar_grow",
    "layer_reveal",
    "network_trace",
    "intersection_reveal",
    "cycle_trace",
    "part_assembly",
    "pulse_compare",
  ]);
  if (!spec || !Array.isArray(spec.scenes) || spec.scenes.length < 1) {
    throw new Error("Spec must include at least 1 scene");
  }
  if (spec.scenes.length > 3) {
    spec.scenes = spec.scenes.slice(0, 3);
  }
  while (spec.scenes.length < 3) {
    spec.scenes.push(makeFallbackScene(spec, spec.scenes.length));
  }
  if (spec.scenes.length !== 3) {
    throw new Error("Spec must include exactly 3 scenes");
  }
  applyDeterministicRouting(spec);
  spec.scenes.forEach((scene, index) => {
    const expectedId = `scene_${String(index + 1).padStart(3, "0")}`;
    const expectedClass = `Scene${String(index + 1).padStart(3, "0")}`;
    scene.id = expectedId;
    scene.class_name = expectedClass;
    if (!allowedTemplates.has(scene.template)) throw new Error(`Unexpected template for ${scene.id}: ${scene.template}`);
    if (!scene.animation_recipe || !allowedRecipes.has(scene.animation_recipe)) {
      scene.animation_recipe = defaultRecipeForTemplate(scene.template);
    }
    scene.duration_sec = 10;
    scene.labels ||= {};
    scene.labels.headline ||= scene.title;
    scene.labels.focus ||= spec.topic || scene.title;
    scene.labels.takeaway ||= "Key idea";
    scene.labels.cause ||= "Cause";
    scene.labels.effect ||= "Effect";
    scene.labels.whole ||= scene.labels.focus;
    scene.labels.x_axis ||= "time";
    scene.labels.y_axis ||= "value";
    scene.labels.left_label ||= "Before";
    scene.labels.right_label ||= "After";
    scene.labels.object_label ||= scene.labels.focus;
    scene.labels.force_label ||= "Force";
    scene.labels.mass_label ||= "Mass";
    scene.labels.acceleration_label ||= "Acceleration";
    scene.labels.supply_label ||= "Supply";
    scene.labels.demand_label ||= "Demand";
    scene.labels.equilibrium_label ||= "Equilibrium";
    scene.labels.leg_a ||= "a";
    scene.labels.leg_b ||= "b";
    scene.labels.hypotenuse ||= "c";
    scene.labels.area_a ||= "a^2";
    scene.labels.area_b ||= "b^2";
    scene.labels.area_c ||= "c^2";
    scene.labels.formula ||= "a^2 + b^2 = c^2";
    if (scene.template === "force_vector" && isPythagoreanFormula(scene.labels.formula)) {
      scene.labels.formula = "F = m \\cdot a";
    }
    scene.labels.area_a = sanitizeMathText(scene.labels.area_a, "a^2");
    scene.labels.area_b = sanitizeMathText(scene.labels.area_b, "b^2");
    scene.labels.area_c = sanitizeMathText(scene.labels.area_c, "c^2");
    scene.labels.formula = sanitizeMathText(scene.labels.formula, "a^2 + b^2 = c^2");
    scene.beats = normalizeList(scene.beats, [], 0);
    const semanticFallback = normalizeList(scene.beats, [scene.labels.focus, scene.labels.takeaway, "Example"], 3);
    scene.terms = normalizeList(scene.terms, semanticFallback, 3);
    if ((scene.template === "equation_summary" || scene.template === "equation_transform") && !isPythagoreanFormula(scene.labels.formula) && looksInstructional(scene.terms)) {
      scene.terms = deriveFormulaTerms(scene.labels.formula, scene.labels.takeaway);
    }
    scene.steps = normalizeList(scene.steps, semanticFallback, 3);
    scene.parts = normalizeList(scene.parts, scene.terms, 3);
    scene.graph_points = normalizeList(scene.graph_points, semanticFallback, 3);
    scene.left_items = normalizeList(scene.left_items, ["Start", "Question"], 2);
    scene.right_items = normalizeList(scene.right_items, ["End", "Answer"], 2);
    scene.trend = normalizeTrend(scene.trend, scene);
    scene.data = normalizeTemplateData(scene);
  });
}

function applyDeterministicRouting(spec: VideoSpec) {
  const text = `${VIDEO_PROMPT} ${spec.topic || ""}`.toLowerCase();
  const templates = spec.scenes.map((scene) => scene.template);
  const ensureTemplate = (template: SceneTemplate, index = 1) => {
    if (templates.includes(template)) return;
    const scene = spec.scenes[index] || spec.scenes[0];
    scene.template = template;
    scene.animation_recipe = defaultRecipeForTemplate(template);
    seedSceneForTemplate(scene, spec.topic || VIDEO_PROMPT);
    templates[index] = template;
  };

  if (/\bpythagorean|right triangle|hypotenuse\b/.test(text)) {
    spec.scenes[0].template = "triangle_intro";
    spec.scenes[1].template = "area_squares";
    spec.scenes[2].template = "equation_summary";
    spec.scenes.forEach((scene) => {
      scene.animation_recipe = defaultRecipeForTemplate(scene.template);
      seedSceneForTemplate(scene, spec.topic || "Pythagorean theorem");
    });
    return;
  }

  if (/\bproof|prove|why .* true|theorem|logical|derive|derivation\b/.test(text)) ensureTemplate("stepwise_proof", 1);
  if (/\bnegative|integer|fraction|decimal|number line|subtract|addition\b/.test(text)) ensureTemplate("number_line_tracker", 1);
  if (/\bangle|degree|ray|rotation|polygon|complementary|supplementary\b/.test(text)) ensureTemplate("angle_geometry", 1);
  if (/\btable|matrix|row|column|classification|organize|compare facts\b/.test(text)) ensureTemplate("table_matrix", 1);
  if (/\btimeline|history|chronolog|milestone|stages over time|roadmap|evolution\b/.test(text)) ensureTemplate("timeline", 1);
  if (/\bbar|bars|ranking|ranked|amount|count|metric|percentage|output|more than|less than\b/.test(text)) ensureTemplate("bar_comparison", 1);
  if (/\blayer|level|hierarchy|earth.?s structure|atmosphere|stack|nested|composition\b/.test(text)) ensureTemplate("layered_diagram", 1);
  if (/\bnetwork|food web|ecosystem|dependency|dependencies|connected|components|communication|system map\b/.test(text)) ensureTemplate("network_map", 1);
  if (/\bsupply|demand|market|price|shortage|surplus|economics\b/.test(text)) ensureTemplate("supply_demand_graph", 1);
  if (/\bforce|motion|velocity|acceleration|newton|mechanics\b/.test(text)) ensureTemplate("force_vector", 0);
  if (/\bcycle|loop|lifecycle|feedback|repeating|recurring\b/.test(text)) ensureTemplate("cycle_loop", 2);
}

function seedSceneForTemplate(scene: SceneSpec, topic: string) {
  scene.labels ||= {};
  scene.labels.focus ||= topic;
  scene.labels.takeaway ||= scene.labels.headline || "Key idea";
  switch (scene.template) {
    case "triangle_intro":
      scene.title ||= "Right Triangle";
      scene.labels.leg_a ||= "a";
      scene.labels.leg_b ||= "b";
      scene.labels.hypotenuse ||= "c";
      break;
    case "area_squares":
      scene.title ||= "Squares on Sides";
      scene.labels.area_a ||= "a^2";
      scene.labels.area_b ||= "b^2";
      scene.labels.area_c ||= "c^2";
      break;
    case "equation_summary":
      scene.labels.formula ||= "a^2 + b^2 = c^2";
      break;
    case "number_line_tracker":
      scene.data ||= {};
      scene.data.markers = normalizeList(scene.data.markers, scene.steps || ["Start", "Move", "Result"], 3).slice(0, 3);
      break;
    case "timeline":
      scene.data ||= {};
      scene.data.events = normalizeList(scene.data.events, scene.steps || ["Start", "Middle", "End"], 3).slice(0, 4);
      break;
    case "bar_comparison":
      scene.data ||= {};
      if (!scene.data.categories?.length) {
        const labels = normalizeList(scene.left_items, scene.terms || ["A", "B", "C"], 3);
        const values = normalizeList(scene.right_items, ["low", "medium", "high"], 3);
        scene.data.categories = labels.slice(0, 3).map((label, index) => ({ label, value: values[index] || "" }));
      }
      break;
    case "layered_diagram":
      scene.data ||= {};
      scene.data.layers = normalizeList(scene.data.layers, scene.parts || scene.terms || ["Outer", "Middle", "Core"], 3).slice(0, 4);
      break;
    case "network_map":
      scene.data ||= {};
      scene.data.nodes = normalizeList(scene.data.nodes, scene.terms || ["Input", "System", "Output"], 3).slice(0, 4);
      break;
    case "stepwise_proof":
      scene.data ||= {};
      scene.data.statements = normalizeList(scene.data.statements, scene.steps || scene.terms || ["Given", "Reason", "Conclusion"], 3).slice(0, 4);
      break;
  }
}

function normalizeTemplateData(scene: SceneSpec): TemplateData {
  const data = scene.data && typeof scene.data === "object" ? scene.data : {};
  const categories = Array.isArray(data.categories)
    ? data.categories
        .map((item) => ({
          label: compactText(item?.label),
          value: compactText(item?.value),
        }))
        .filter((item) => item.label || item.value)
        .slice(0, 3)
    : [];
  const edges = Array.isArray(data.edges)
    ? data.edges
        .map((item) => ({
          from: compactText(item?.from),
          to: compactText(item?.to),
          label: compactText(item?.label),
        }))
        .filter((item) => item.from && item.to)
        .slice(0, 5)
    : [];
  return {
    markers: normalizeList(data.markers, scene.steps || [], 0).slice(0, 4),
    events: normalizeList(data.events, scene.steps || [], 0).slice(0, 4),
    categories,
    layers: normalizeList(data.layers, scene.parts || [], 0).slice(0, 4),
    nodes: normalizeList(data.nodes, scene.terms || [], 0).slice(0, 4),
    edges,
    rows: normalizeList(data.rows, scene.left_items || [], 0).slice(0, 3),
    columns: normalizeList(data.columns, scene.right_items || [], 0).slice(0, 3),
    statements: normalizeList(data.statements, scene.steps || [], 0).slice(0, 4),
    parts: normalizeList(data.parts, scene.parts || [], 0).slice(0, 4),
  };
}

function makeFallbackScene(spec: VideoSpec, index: number): SceneSpec {
  const sceneNumber = index + 1;
  return {
    id: `scene_${String(sceneNumber).padStart(3, "0")}`,
    class_name: `Scene${String(sceneNumber).padStart(3, "0")}`,
    title: sceneNumber === 3 ? "Key Takeaway" : spec.topic || "Summary",
    narration: "The final idea connects the visual pattern back to the main explanation.",
    template: "concept_intro",
    animation_recipe: "focus_reveal",
    duration_sec: 10,
    labels: {
      focus: spec.topic || "Main idea",
      takeaway: "Key idea",
    },
    terms: ["Cause", "Change", "Result"],
    steps: ["Cause", "Change", "Result"],
    parts: ["Cause", "Change", "Result"],
    graph_points: ["Start", "Middle", "Result"],
    left_items: ["Before", "Start"],
    right_items: ["After", "Result"],
    trend: "up",
    beats: ["Summarize", "Connect", "Conclude"],
  };
}

function defaultRecipeForTemplate(template: SceneTemplate): AnimationRecipe {
  switch (template) {
    case "concept_intro":
      return "focus_reveal";
    case "process_flow":
    case "cause_effect":
      return "staggered_build";
    case "compare_layout":
      return "pulse_compare";
    case "part_to_whole":
      return "part_assembly";
    case "graph_explainer":
      return "curve_sweep";
    case "moving_dot_graph":
      return "moving_trace";
    case "equation_transform":
      return "equation_transform";
    case "number_line_tracker":
      return "number_line_trace";
    case "angle_geometry":
      return "angle_highlight";
    case "table_matrix":
      return "table_reveal";
    case "stepwise_proof":
      return "proof_build";
    case "timeline":
      return "timeline_build";
    case "bar_comparison":
      return "bar_grow";
    case "layered_diagram":
      return "layer_reveal";
    case "network_map":
      return "network_trace";
    case "cycle_loop":
      return "cycle_trace";
    case "force_vector":
      return "vector_push";
    case "supply_demand_graph":
      return "intersection_reveal";
    case "triangle_intro":
    case "area_squares":
      return "trace_path";
    case "equation_summary":
      return "equation_emphasis";
  }
}

function normalizeList(value: string[] | undefined, fallback: string[], minLength: number) {
  const cleaned = (Array.isArray(value) ? value : [])
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .slice(0, 4);
  for (const item of fallback) {
    if (cleaned.length >= minLength) break;
    cleaned.push(item);
  }
  return cleaned;
}

function compactText(value: unknown) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function normalizeTrend(value: string | undefined, scene: SceneSpec): "up" | "down" | "flat" {
  if (value === "up" || value === "down" || value === "flat") return value;
  const text = [
    scene.title,
    scene.narration,
    scene.labels.y_axis,
    scene.labels.takeaway,
    ...(scene.graph_points || []),
  ]
    .join(" ")
    .toLowerCase();
  if (/\b(decrease|decreases|decline|declines|drop|drops|fall|falls|lower|low|less|reduce|reduces|resting heart rate)\b/.test(text)) {
    return "down";
  }
  if (/\b(flat|steady|constant|stable|unchanged)\b/.test(text)) return "flat";
  return "up";
}

function sanitizeMathText(value: string | undefined, fallback: string) {
  const normalized = String(value || fallback)
    .replaceAll("²", "^2")
    .replaceAll("³", "^3")
    .replace(/\s*\*\s*/g, " \\cdot ")
    .replace(/\ba\s+squared\b/gi, "a^2")
    .replace(/\bb\s+squared\b/gi, "b^2")
    .replace(/\bc\s+squared\b/gi, "c^2")
    .replace(/\ba\^2\s*\+\s*b\^2\s*=\s*c\^2\b/i, "a^2 + b^2 = c^2")
    .trim();
  return normalized || fallback;
}

function isPythagoreanFormula(value: string | undefined) {
  return /a\^2/.test(value || "") && /b\^2/.test(value || "") && /c\^2/.test(value || "");
}

function looksInstructional(values: string[] | undefined) {
  return (values || []).some((value) => /\b(display|label|write|show|highlight|final|animate|draw|plot)\b/i.test(value));
}

function deriveFormulaTerms(formula: string | undefined, fallback: string | undefined) {
  const normalized = (formula || "").toLowerCase();
  if (/f\s*=/.test(normalized) && /\bm\b/.test(normalized) && /\ba\b/.test(normalized)) {
    return ["F: Force", "m: Mass", "a: Acceleration"];
  }
  if (/\bp\b/.test(normalized) && /\br\b/.test(normalized) && /\bt\b/.test(normalized)) {
    return ["P: Principal", "r: Rate", "t: Time"];
  }
  if (/\bv\b/.test(normalized) && /\bd\b/.test(normalized) && /\bt\b/.test(normalized)) {
    return ["v: Speed", "d: Distance", "t: Time"];
  }
  return normalizeList(undefined, [fallback || "Formula", "Variables", "Relationship"], 3);
}

function deriveFormulaTransform(formula: string | undefined, takeaway: string | undefined, narration: string | undefined): [string, string] {
  const start = formula || "a = b";
  const text = [formula, takeaway, narration].join(" ").toLowerCase();
  if (/f\s*=/.test(text) && /\bm\b/.test(text) && /\ba\b/.test(text) && /\b(divid|isolate|acceleration|a\s*=)\b/.test(text)) {
    return ["F = m \\cdot a", "a = {F \\over m}"];
  }
  if (/a\s*=/.test(text) && /p/.test(text) && /r/.test(text) && /n/.test(text)) {
    return [start, "A = P(1 + r)^t"];
  }
  if (isPythagoreanFormula(start)) {
    return [start, "c = \\sqrt{a^2 + b^2}"];
  }
  return [start, takeaway && /[=+\-^\\/]/.test(takeaway) ? takeaway : start];
}

function normalizeTransformFormula(formula: string, fallback: string) {
  const sanitized = sanitizeMathText(formula, fallback).trim();
  const simpleFraction = sanitized.match(/^(.+?)\s*=\s*([A-Za-z0-9^{}\\]+)\s*\/\s*([A-Za-z0-9^{}\\]+)$/);
  if (simpleFraction) {
    return `${simpleFraction[1].trim()} = {${simpleFraction[2].trim()} \\over ${simpleFraction[3].trim()}}`;
  }
  return sanitized;
}

function renderScenePython(scene: SceneSpec) {
  const body = renderSceneBody(scene);
  return `from manim import *
from scene_helpers import *

class ${scene.class_name}(Scene):
    def construct(self):
        setup_scene(self)
        title = make_title(${py(scene.title)})
        subtitle = make_subtitle(${py(scene.narration)})
        self.add_subcaption(${py(scene.narration)}, duration=10)
        self.play(FadeIn(title), FadeIn(subtitle), run_time=0.35)
${body}
        self.wait(0.8)
`;
}

function renderSceneBody(scene: SceneSpec) {
  switch (scene.template) {
    case "concept_intro":
      return conceptIntroBody(scene);
    case "process_flow":
      return processFlowBody(scene);
    case "compare_layout":
      return compareLayoutBody(scene);
    case "cause_effect":
      return causeEffectBody(scene);
    case "part_to_whole":
      return partToWholeBody(scene);
    case "graph_explainer":
      return graphExplainerBody(scene);
    case "moving_dot_graph":
      return movingDotGraphBody(scene);
    case "equation_transform":
      return equationTransformBody(scene);
    case "number_line_tracker":
      return numberLineTrackerBody(scene);
    case "angle_geometry":
      return angleGeometryBody(scene);
    case "table_matrix":
      return tableMatrixBody(scene);
    case "stepwise_proof":
      return stepwiseProofBody(scene);
    case "timeline":
      return timelineBody(scene);
    case "bar_comparison":
      return barComparisonBody(scene);
    case "layered_diagram":
      return layeredDiagramBody(scene);
    case "network_map":
      return networkMapBody(scene);
    case "cycle_loop":
      return cycleLoopBody(scene);
    case "force_vector":
      return forceVectorBody(scene);
    case "supply_demand_graph":
      return supplyDemandGraphBody(scene);
    case "triangle_intro":
      return triangleIntroBody(scene);
    case "area_squares":
      return areaSquaresBody(scene);
    case "equation_summary":
      return equationSummaryBody(scene);
  }
}

function conceptIntroBody(scene: SceneSpec) {
  const terms = normalizeList(scene.terms, [scene.labels.focus || scene.title, scene.labels.takeaway || "Key idea", "Example"], 3);
  if (scene.animation_recipe === "focus_reveal") {
    return `        focus = make_topic_pill(${py(scene.labels.focus || scene.title)}, PRIMARY_COLOR, width=3.35)
        orbit = make_orbit_terms(${py(scene.labels.focus || scene.title)}, ${JSON.stringify(terms)})
        diagram = safe_center_layout(orbit, max_width=8.6, max_height=2.75, min_width=6.4, min_height=2.15)
        validate_layout(diagram)
        focus = diagram[0]
        terms = diagram[1]
        connectors = diagram[2]
        self.play(GrowFromCenter(focus), run_time=0.75)
        self.play(Create(connectors), FadeIn(terms), run_time=1.1)
        self.play(PulseMobject(focus, color=WARNING_COLOR), run_time=0.9)
        self.wait(1.95)
`;
  }
  return `        focus = make_topic_pill(${py(scene.labels.focus || scene.title)}, PRIMARY_COLOR, width=3.15)
        term_1 = make_topic_pill(${py(terms[0])}, SECONDARY_COLOR, width=2.05)
        term_2 = make_topic_pill(${py(terms[1])}, ACCENT_COLOR, width=2.05)
        term_3 = make_topic_pill(${py(terms[2])}, WARNING_COLOR, width=2.05)
        terms = VGroup(term_1, term_2, term_3).arrange(DOWN, buff=0.2)
        diagram = safe_center_layout([focus, terms], direction=RIGHT, buff=0.72, max_width=8.7, max_height=2.75, min_width=6.6, min_height=1.85)
        validate_layout(diagram)
        self.play(GrowFromCenter(focus), run_time=0.7)
        self.play(FadeIn(term_1), FadeIn(term_2), FadeIn(term_3), run_time=0.95)
        self.play(Circumscribe(focus, color=WARNING_COLOR), run_time=0.9)
        self.wait(2.0)
`;
}

function processFlowBody(scene: SceneSpec) {
  const steps = normalizeList(scene.steps, ["Input", "Change", "Result"], 3).slice(0, 4);
  return `        diagram = make_process_flow(${JSON.stringify(steps)})
        validate_layout(diagram)
        boxes = diagram[0]
        arrows = diagram[1]
        self.play(FadeIn(boxes[0]), run_time=0.5)
        if len(boxes) > 1:
            self.play(FadeIn(boxes[1]), Create(arrows[0]), run_time=0.55)
        if len(boxes) > 2:
            self.play(FadeIn(boxes[2]), Create(arrows[1]), run_time=0.55)
        if len(boxes) > 3:
            self.play(FadeIn(boxes[3]), Create(arrows[2]), run_time=0.55)
        self.play(Circumscribe(diagram, color=WARNING_COLOR), run_time=0.85)
        self.wait(1.9)
`;
}

function compareLayoutBody(scene: SceneSpec) {
  const leftItems = normalizeList(scene.left_items, ["Before", "Question"], 2);
  const rightItems = normalizeList(scene.right_items, ["After", "Answer"], 2);
  return `        left = make_comparison_panel(${py(scene.labels.left_label)}, ${JSON.stringify(leftItems)}, PRIMARY_COLOR)
        right = make_comparison_panel(${py(scene.labels.right_label)}, ${JSON.stringify(rightItems)}, ACCENT_COLOR)
        diagram = two_column_layout(left, right)
        validate_layout(diagram)
        self.play(FadeIn(left), run_time=0.75)
        self.play(FadeIn(right), run_time=0.75)
        self.play(Circumscribe(right, color=WARNING_COLOR), run_time=0.85)
        self.wait(2.1)
`;
}

function causeEffectBody(scene: SceneSpec) {
  const factors = normalizeList(scene.terms, ["Input", "Trigger", "Change"], 3);
  return `        cause = make_topic_pill(${py(scene.labels.cause)}, PRIMARY_COLOR, width=2.25)
        effect = make_topic_pill(${py(scene.labels.effect)}, ACCENT_COLOR, width=2.25)
        factors = callout_stack(${JSON.stringify(factors)}, colors=[SECONDARY_COLOR, WARNING_COLOR, TEXT_COLOR])
        core_nodes = VGroup(cause, effect).arrange(RIGHT, buff=1.15)
        arrow = make_safe_arrow(cause, effect, color=WARNING_COLOR, stroke_width=5, pad=0.05, buff=0.04)
        core = VGroup(core_nodes, arrow)
        diagram = safe_center_layout([core, factors], direction=DOWN, buff=0.42, max_width=8.7, max_height=2.75, min_width=6.4, min_height=1.9)
        validate_layout(diagram)
        self.play(FadeIn(cause), run_time=0.6)
        self.play(GrowArrow(arrow), FadeIn(factors), run_time=0.85)
        self.play(FadeIn(effect), Circumscribe(effect, color=WARNING_COLOR), run_time=0.95)
        self.wait(2.0)
`;
}

function partToWholeBody(scene: SceneSpec) {
  const parts = normalizeList(scene.data?.parts, scene.parts || scene.terms || ["Part 1", "Part 2", "Part 3"], 3).slice(0, 4);
  return `        parts = make_part_to_whole(${JSON.stringify(parts)}, ${py(scene.labels.whole)})
        diagram = safe_center_layout(parts, max_width=8.7, max_height=2.75, min_width=6.5, min_height=1.8)
        validate_layout(diagram)
        part_group = parts[0]
        whole = parts[2]
        self.play(FadeIn(part_group[0]), run_time=0.45)
        if len(part_group) > 1:
            self.play(FadeIn(part_group[1]), run_time=0.45)
        if len(part_group) > 2:
            self.play(FadeIn(part_group[2]), run_time=0.45)
        if len(part_group) > 3:
            self.play(FadeIn(part_group[3]), run_time=0.45)
        self.play(FadeIn(whole), Circumscribe(whole, color=WARNING_COLOR), run_time=0.95)
        self.wait(1.9)
`;
}

function graphExplainerBody(scene: SceneSpec) {
  return `        diagram = make_trend_graph(${py(scene.labels.x_axis)}, ${py(scene.labels.y_axis)}, ${py(scene.labels.takeaway)}, trend=${py(scene.trend)})
        validate_layout(diagram)
        axes = diagram[0]
        curve = diagram[1]
        label = diagram[2]
        self.play(Create(axes), run_time=0.75)
        self.play(Create(curve), run_time=${scene.animation_recipe === "curve_sweep" ? "1.25" : "1.0"})
        self.play(FadeIn(label), PulseMobject(label, color=WARNING_COLOR), run_time=0.9)
        self.wait(2.1)
`;
}

function movingDotGraphBody(scene: SceneSpec) {
  return `        diagram = make_moving_dot_graph(${py(scene.labels.x_axis)}, ${py(scene.labels.y_axis)}, ${py(scene.labels.takeaway)}, trend=${py(scene.trend)})
        validate_layout(diagram)
        axes = diagram[0]
        path = diagram[1]
        dot = diagram[2]
        trace = diagram[3]
        label = diagram[4]
        self.play(Create(axes), Create(path), run_time=0.85)
        self.add(trace, dot)
        self.play(MoveAlongPath(dot, path), UpdateTrace(trace, path, dot), run_time=1.8, rate_func=smooth)
        trace.clear_updaters()
        self.play(FadeIn(label), PulseMobject(label, color=WARNING_COLOR), run_time=0.9)
        self.wait(1.6)
`;
}

function equationTransformBody(scene: SceneSpec) {
  const terms = normalizeList(scene.terms, deriveFormulaTerms(scene.labels.formula, scene.labels.takeaway), 3);
  const fallbackTransform = deriveFormulaTransform(scene.labels.formula, scene.labels.takeaway, scene.narration);
  const startFormula = terms[0] && /[=+\-^\\/]/.test(terms[0]) ? terms[0] : fallbackTransform[0];
  const endFormula =
    scene.labels.takeaway && /[=+\-^\\/]/.test(scene.labels.takeaway)
      ? scene.labels.takeaway
      : terms[1] && /[=+\-^\\/]/.test(terms[1])
        ? terms[1]
        : fallbackTransform[1];
  const displayStartFormula = normalizeTransformFormula(startFormula, fallbackTransform[0]);
  const displayEndFormula = normalizeTransformFormula(endFormula, fallbackTransform[1]);
  return `        diagram = make_equation_transform(${py(displayStartFormula)}, ${py(displayEndFormula)}, ${JSON.stringify(terms.slice(0, 3))})
        start_formula = diagram[0]
        arrow = diagram[1]
        end_formula = diagram[2]
        notes = diagram[3]
        validate_layout(diagram)
        self.play(Write(start_formula), run_time=0.85)
        self.play(Create(arrow), Write(end_formula), run_time=1.05)
        self.play(FadeIn(notes), PulseMobject(end_formula, color=WARNING_COLOR), run_time=0.95)
        self.wait(1.85)
`;
}

function numberLineTrackerBody(scene: SceneSpec) {
  const steps = normalizeList(scene.data?.markers, scene.steps || scene.terms || ["Start", "Move", "Result"], 3).slice(0, 4);
  return `        diagram = make_number_line_tracker(${JSON.stringify(steps)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        line = diagram[0]
        ticks = diagram[1]
        marker = diagram[2]
        path = diagram[3]
        label = diagram[4]
        self.play(Create(line), FadeIn(ticks), run_time=0.8)
        self.play(FadeIn(marker), run_time=0.35)
        self.play(MoveAlongPath(marker, path), Create(path), run_time=1.45, rate_func=smooth)
        self.play(FadeIn(label), PulseMobject(label, color=WARNING_COLOR), run_time=0.9)
        self.wait(1.9)
`;
}

function angleGeometryBody(scene: SceneSpec) {
  const facts = normalizeList(scene.terms, [scene.labels.takeaway || "Angle", "Two rays", "Shared vertex"], 3);
  return `        diagram = make_angle_geometry(${py(scene.labels.takeaway)}, ${JSON.stringify(facts)})
        validate_layout(diagram)
        rays = diagram[0]
        arc = diagram[1]
        label = diagram[2]
        facts = diagram[3]
        self.play(Create(rays), run_time=0.85)
        self.play(Create(arc), FadeIn(label), run_time=0.85)
        self.play(FadeIn(facts), PulseMobject(arc, color=WARNING_COLOR), run_time=0.95)
        self.wait(2.0)
`;
}

function tableMatrixBody(scene: SceneSpec) {
  const rows = normalizeList(scene.data?.rows, scene.left_items || ["Case A", "Case B", "Case C"], 3).slice(0, 3);
  const cols = normalizeList(scene.data?.columns, scene.right_items || scene.terms || ["Value 1", "Value 2"], 2).slice(0, 3);
  return `        diagram = make_table_matrix(${JSON.stringify(rows)}, ${JSON.stringify(cols)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        grid = diagram[0]
        row_labels = diagram[1]
        col_labels = diagram[2]
        values = diagram[3]
        highlight = diagram[4]
        takeaway = diagram[5]
        self.play(Create(grid), FadeIn(col_labels), run_time=0.75)
        self.play(FadeIn(row_labels), FadeIn(values), run_time=1.05)
        self.play(Create(highlight), FadeIn(takeaway), run_time=0.85)
        self.wait(2.05)
`;
}

function stepwiseProofBody(scene: SceneSpec) {
  const steps = normalizeList(scene.data?.statements, scene.steps || scene.terms || ["Given", "Reason", "Conclusion"], 3).slice(0, 4);
  return `        diagram = make_stepwise_proof(${JSON.stringify(steps)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        boxes = diagram[0]
        arrows = diagram[1]
        conclusion = diagram[2]
        self.play(FadeIn(boxes[0]), run_time=0.45)
        if len(boxes) > 1:
            self.play(FadeIn(boxes[1]), Create(arrows[0]), run_time=0.55)
        if len(boxes) > 2:
            self.play(FadeIn(boxes[2]), Create(arrows[1]), run_time=0.55)
        if len(boxes) > 3:
            self.play(FadeIn(boxes[3]), Create(arrows[2]), run_time=0.55)
        self.play(FadeIn(conclusion), run_time=0.45)
        self.play(PulseMobject(conclusion, color=WARNING_COLOR), run_time=0.75)
        self.wait(1.9)
`;
}

function timelineBody(scene: SceneSpec) {
  const steps = normalizeList(scene.data?.events, scene.steps || scene.terms || ["Start", "Middle", "Now"], 3).slice(0, 4);
  return `        diagram = make_timeline(${JSON.stringify(steps)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        axis = diagram[0]
        nodes = diagram[1]
        labels = diagram[2]
        takeaway = diagram[3]
        self.play(Create(axis), run_time=0.65)
        self.play(FadeIn(nodes[0]), FadeIn(labels[0]), run_time=0.45)
        if len(nodes) > 1:
            self.play(FadeIn(nodes[1]), FadeIn(labels[1]), run_time=0.45)
        if len(nodes) > 2:
            self.play(FadeIn(nodes[2]), FadeIn(labels[2]), run_time=0.45)
        if len(nodes) > 3:
            self.play(FadeIn(nodes[3]), FadeIn(labels[3]), run_time=0.45)
        self.play(FadeIn(takeaway), PulseMobject(nodes[-1], color=WARNING_COLOR), run_time=0.95)
        self.wait(1.9)
`;
}

function barComparisonBody(scene: SceneSpec) {
  const dataCategories = Array.isArray(scene.data?.categories) ? scene.data.categories : [];
  const categories = normalizeList(
    dataCategories.map((item) => item.label || ""),
    scene.left_items || scene.terms || ["A", "B", "C"],
    3,
  ).slice(0, 3);
  const values = normalizeList(dataCategories.map((item) => item.value || ""), scene.right_items || ["low", "medium", "high"], 3).slice(0, 3);
  return `        diagram = make_bar_comparison(${JSON.stringify(categories)}, ${JSON.stringify(values)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        axes = diagram[0]
        bars = diagram[1]
        labels = diagram[2]
        takeaway = diagram[3]
        self.play(Create(axes), run_time=0.55)
        self.play(LaggedStart(*[GrowFromEdge(bar, DOWN) for bar in bars], lag_ratio=0.2), run_time=1.15)
        self.play(FadeIn(labels), FadeIn(takeaway), PulseMobject(bars[-1], color=WARNING_COLOR), run_time=1.0)
        self.wait(2.0)
`;
}

function layeredDiagramBody(scene: SceneSpec) {
  const layers = normalizeList(scene.data?.layers, scene.parts || scene.terms || ["Outer", "Middle", "Core"], 3).slice(0, 4);
  return `        diagram = make_layered_diagram(${JSON.stringify(layers)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        layer_group = diagram[0]
        labels = diagram[1]
        takeaway = diagram[2]
        self.play(FadeIn(layer_group[0]), run_time=0.45)
        if len(layer_group) > 1:
            self.play(FadeIn(layer_group[1]), run_time=0.45)
        if len(layer_group) > 2:
            self.play(FadeIn(layer_group[2]), run_time=0.45)
        if len(layer_group) > 3:
            self.play(FadeIn(layer_group[3]), run_time=0.45)
        self.play(FadeIn(labels), FadeIn(takeaway), PulseMobject(layer_group[-1], color=WARNING_COLOR), run_time=1.0)
        self.wait(1.9)
`;
}

function networkMapBody(scene: SceneSpec) {
  const nodes = normalizeList(scene.data?.nodes, scene.terms || [scene.labels.focus || "System", scene.labels.cause || "Input", scene.labels.effect || "Output"], 3).slice(0, 4);
  const edges = Array.isArray(scene.data?.edges) ? scene.data.edges : [];
  const links = normalizeList(edges.map((item) => item.label || ""), scene.steps || ["connects", "influences", "changes"], 3).slice(0, 3);
  return `        diagram = make_network_map(${JSON.stringify(nodes)}, ${JSON.stringify(links)}, ${py(scene.labels.takeaway)})
        validate_layout(diagram)
        node_group = diagram[0]
        edge_group = diagram[1]
        link_labels = diagram[2]
        takeaway = diagram[3]
        self.play(FadeIn(node_group), run_time=0.85)
        self.play(Create(edge_group), FadeIn(link_labels), run_time=1.15)
        self.play(FadeIn(takeaway), PulseMobject(node_group[0], color=WARNING_COLOR), run_time=0.95)
        self.wait(1.95)
`;
}

function cycleLoopBody(scene: SceneSpec) {
  const steps = normalizeList(scene.steps, scene.terms || ["Start", "Change", "Return"], 3).slice(0, 4);
  return `        diagram = make_cycle_loop(${JSON.stringify(steps)})
        validate_layout(diagram)
        nodes = diagram[0]
        arrows = diagram[1]
        self.play(FadeIn(nodes[0]), run_time=0.45)
        if len(nodes) > 1:
            self.play(FadeIn(nodes[1]), Create(arrows[0]), run_time=0.65)
        if len(nodes) > 2:
            self.play(FadeIn(nodes[2]), Create(arrows[1]), run_time=0.65)
        if len(nodes) > 3:
            self.play(FadeIn(nodes[3]), Create(arrows[2]), run_time=0.65)
        self.play(Create(arrows[-1]), PulseMobject(diagram, color=WARNING_COLOR), run_time=0.9)
        self.wait(1.9)
`;
}

function forceVectorBody(scene: SceneSpec) {
  return `        diagram = make_force_vector_diagram(${py(scene.labels.object_label)}, ${py(scene.labels.force_label)}, ${py(scene.labels.mass_label)}, ${py(scene.labels.acceleration_label)}, ${py(scene.labels.formula)})
        validate_layout(diagram)
        body = diagram[0]
        force = diagram[1]
        acceleration = diagram[2]
        formula = diagram[3]
        self.play(FadeIn(body), run_time=0.65)
        self.play(GrowArrow(force[0]), FadeIn(force[1]), body.animate.shift(RIGHT * 0.22), run_time=0.85)
        self.play(GrowArrow(acceleration[0]), FadeIn(acceleration[1]), body.animate.shift(RIGHT * 0.22), run_time=0.85)
        self.play(Write(formula), PulseMobject(formula, color=WARNING_COLOR), run_time=0.95)
        self.wait(1.9)
`;
}

function supplyDemandGraphBody(scene: SceneSpec) {
  return `        diagram = make_supply_demand_graph(${py(scene.labels.x_axis || "quantity")}, ${py(scene.labels.y_axis || "price")}, ${py(scene.labels.supply_label)}, ${py(scene.labels.demand_label)}, ${py(scene.labels.equilibrium_label)})
        validate_layout(diagram)
        axes = diagram[0]
        supply = diagram[1]
        demand = diagram[2]
        equilibrium = diagram[3]
        self.play(Create(axes), run_time=0.65)
        self.play(Create(demand), run_time=0.8)
        self.play(Create(supply), run_time=0.8)
        self.play(FadeIn(equilibrium), PulseMobject(equilibrium, color=WARNING_COLOR), run_time=0.95)
        self.wait(2.0)
`;
}

function triangleIntroBody(scene: SceneSpec) {
  return `        p0 = ORIGIN
        p1 = RIGHT * 3.2
        p2 = UP * 2.4
        triangle = Polygon(p0, p1, p2, color=TEXT_COLOR, stroke_width=6)
        marker = make_right_angle_marker(p0, size=0.34, color=WARNING_COLOR)
        label_a = make_label(${py(scene.labels.leg_a)}, PRIMARY_COLOR).next_to(Line(p0, p2), LEFT, buff=0.22)
        label_b = make_label(${py(scene.labels.leg_b)}, SECONDARY_COLOR).next_to(Line(p0, p1), DOWN, buff=0.22)
        label_c = make_label(${py(scene.labels.hypotenuse)}, ACCENT_COLOR).move_to((p1 + p2) / 2 + UP * 0.34 + RIGHT * 0.28)
        diagram = safe_center_layout(VGroup(triangle, marker, label_a, label_b, label_c), max_width=5.4, max_height=2.25, min_width=3.8, min_height=1.65)
        validate_layout(diagram)
        self.play(Create(triangle), FadeIn(marker), run_time=0.9)
        self.play(FadeIn(label_a), FadeIn(label_b), run_time=0.65)
        self.play(Indicate(triangle, color=ACCENT_COLOR, scale_factor=1.04), FadeIn(label_c), run_time=0.9)
        self.wait(2.2)
`;
}

function areaSquaresBody(scene: SceneSpec) {
  return `        tri = Polygon(ORIGIN, RIGHT * 1.35, UP * 1.0, color=MUTED_COLOR, stroke_width=4)
        square_a = area_square(${py(scene.labels.area_a)}, PRIMARY_COLOR, 0.78)
        square_b = area_square(${py(scene.labels.area_b)}, SECONDARY_COLOR, 0.95)
        square_c = area_square(${py(scene.labels.area_c)}, ACCENT_COLOR, 1.28)
        plus = make_label("+", TEXT_COLOR, 34)
        equals = make_label("=", TEXT_COLOR, 34)
        row = VGroup(tri, square_a, plus, square_b, equals, square_c).arrange(RIGHT, buff=0.22)
        captions = callout_stack(["leg area", "leg area", "hypotenuse area"], colors=[PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR])
        diagram = safe_center_layout([row, captions], direction=RIGHT, buff=0.48, max_width=6.9, max_height=2.25, min_width=4.4, min_height=1.25)
        validate_layout(diagram)
        self.play(FadeIn(tri), run_time=0.45)
        self.play(GrowFromCenter(square_a), GrowFromCenter(square_b), run_time=0.75)
        self.play(FadeIn(plus), FadeIn(equals), GrowFromCenter(square_c), FadeIn(captions), run_time=0.95)
        self.wait(2.0)
`;
}

function equationSummaryBody(scene: SceneSpec) {
  if (!isPythagoreanFormula(scene.labels.formula)) return genericEquationSummaryBody(scene);
  return `        square_a = area_square(${py(scene.labels.area_a)}, PRIMARY_COLOR, 0.8)
        square_b = area_square(${py(scene.labels.area_b)}, SECONDARY_COLOR, 0.8)
        square_c = area_square(${py(scene.labels.area_c)}, ACCENT_COLOR, 1.05)
        plus = make_label("+", TEXT_COLOR, 32)
        equals = make_label("=", TEXT_COLOR, 32)
        visual = VGroup(square_a, plus, square_b, equals, square_c).arrange(RIGHT, buff=0.2)
        formula = make_formula(${py(scene.labels.formula || "a^2 + b^2 = c^2")}, scale=0.85)
        diagram = formula_below_layout(visual, formula)
        validate_layout(diagram)
        self.play(FadeIn(square_a), FadeIn(square_b), run_time=0.65)
        self.play(FadeIn(plus), FadeIn(equals), GrowFromCenter(square_c), run_time=0.8)
        self.play(Write(formula), Circumscribe(formula, color=WARNING_COLOR), run_time=1.0)
        self.wait(2.2)
`;
}

function genericEquationSummaryBody(scene: SceneSpec) {
  const terms = normalizeList(scene.terms, ["Force", "Mass", "Acceleration"], 3);
  return `        formula = make_formula(${py(scene.labels.formula)}, scale=1.25)
        terms = callout_stack(${JSON.stringify(terms)}, colors=[PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR])
        diagram = safe_center_layout([formula, terms], direction=DOWN, buff=0.34, max_width=8.6, max_height=2.65, min_width=5.4, min_height=1.75)
        validate_layout(diagram)
        self.play(Write(formula), run_time=0.95)
        self.play(FadeIn(terms), run_time=0.8)
        self.play(PulseMobject(formula, color=WARNING_COLOR), run_time=0.95)
        self.wait(2.0)
`;
}

async function writeSceneSources(scenes: SceneSpec[], artifactDir: string) {
  for (const scene of scenes) {
    await writeFile(path.join(artifactDir, `${scene.id}.py`), renderScenePython(scene), "utf8");
  }
}

async function renderScenesWithRepair(
  spec: VideoSpec,
  artifactDir: string,
): Promise<{ renderedScenes: RenderedScene[]; repairedSceneIds: string[]; repairElapsedMs: number }> {
  const settled = await Promise.allSettled(spec.scenes.map((scene) => renderScene(scene, artifactDir)));
  const renderedScenes: RenderedScene[] = [];
  const failures: Array<{ scene: SceneSpec; error: string }> = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") renderedScenes.push(result.value);
    else failures.push({ scene: spec.scenes[index], error: result.reason instanceof Error ? result.reason.message : String(result.reason) });
  });
  if (failures.length === 0) return { renderedScenes, repairedSceneIds: [], repairElapsedMs: 0 };
  if (!REPAIR_ON_RENDER_FAILURE) throw new Error(`Render failed and repair is disabled\n${failures.map((item) => `${item.scene.id}: ${item.error}`).join("\n")}`);

  const repairStartedAt = performance.now();
  const repairedSceneIds: string[] = [];
  logStep(`render repair start scenes=${failures.map((item) => item.scene.id).join(",")}`);
  for (const failure of failures) {
    const sceneIndex = spec.scenes.findIndex((scene) => scene.id === failure.scene.id);
    if (sceneIndex < 0) continue;
    const repairedScene = await generateSceneRepair(
      spec,
      failure.scene,
      [{ render_error: failure.error.slice(-4000), guidance: "Fix labels/formulas/data so this deterministic template renders successfully." }],
      artifactDir,
    );
    spec.scenes[sceneIndex] = repairedScene;
    validateSpec(spec);
    await writeFile(path.join(artifactDir, `${repairedScene.id}.py`), renderScenePython(repairedScene), "utf8");
    try {
      const rendered = await renderScene(repairedScene, artifactDir);
      renderedScenes.push(rendered);
      repairedSceneIds.push(repairedScene.id);
    } catch (error) {
      throw new Error(`Render repair failed for ${repairedScene.id}\nOriginal error:\n${failure.error}\nRepair error:\n${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await writeJson(path.join(artifactDir, "render_repair_summary.json"), {
    repaired_scene_ids: repairedSceneIds,
    failures: failures.map((failure) => ({ scene_id: failure.scene.id, error: failure.error.slice(-2000) })),
  });
  return { renderedScenes, repairedSceneIds, repairElapsedMs: elapsed(repairStartedAt) };
}

async function repairScenesFromQa(
  spec: VideoSpec,
  visualQa: VisualQa,
  renderedScenes: RenderedScene[],
  artifactDir: string,
): Promise<{ repairedSceneIds: string[]; renderedScenes: RenderedScene[] }> {
  const badSceneIds = [
    ...new Set(
      visualQa.frames
        .filter((frame) => frame.touches_edge || frame.center_touches_edge || frame.looks_sparse || frame.looks_tiny)
        .map((frame) => frame.scene_id),
    ),
  ];
  if (badSceneIds.length === 0) return { repairedSceneIds: [], renderedScenes };

  logStep(`qa repair start scenes=${badSceneIds.join(",")}`);
  const repairedSceneIds: string[] = [];
  const nextRendered = [...renderedScenes];
  for (const sceneId of badSceneIds) {
    const sceneIndex = spec.scenes.findIndex((scene) => scene.id === sceneId);
    if (sceneIndex < 0) continue;
    const originalScene = spec.scenes[sceneIndex];
    const frameFindings = visualQa.frames
      .filter((frame) => frame.scene_id === sceneId)
      .map((frame) => ({
        timestamp_sec: frame.timestamp_sec,
        looks_tiny: frame.looks_tiny,
        looks_sparse: frame.looks_sparse,
        touches_edge: frame.touches_edge,
        center_touches_edge: frame.center_touches_edge,
        main_content_coverage: frame.main_content_coverage,
        center_content_coverage: frame.center_content_coverage,
      }));
    const repairedScene = await generateSceneRepair(spec, originalScene, frameFindings, artifactDir);
    spec.scenes[sceneIndex] = repairedScene;
    validateSpec(spec);
    await writeFile(path.join(artifactDir, `${repairedScene.id}.py`), renderScenePython(repairedScene), "utf8");
    const rendered = await renderScene(repairedScene, artifactDir);
    const renderedIndex = nextRendered.findIndex((scene) => scene.scene_id === repairedScene.id);
    if (renderedIndex >= 0) nextRendered[renderedIndex] = rendered;
    else nextRendered.push(rendered);
    repairedSceneIds.push(repairedScene.id);
  }
  await writeJson(path.join(artifactDir, "repair_summary.json"), {
    repaired_scene_ids: repairedSceneIds,
    original_warnings: visualQa.warnings,
  });
  return { repairedSceneIds, renderedScenes: nextRendered };
}

async function generateSceneRepair(
  spec: VideoSpec,
  scene: SceneSpec,
  frameFindings: unknown[],
  artifactDir: string,
): Promise<SceneSpec> {
  const repairPrompt = `Repair one scene spec for a deterministic Manim renderer.

Original video request:
${VIDEO_PROMPT}

Keep this exact scene id, class_name, template, animation_recipe, and duration_sec:
${JSON.stringify(
  {
    id: scene.id,
    class_name: scene.class_name,
    template: scene.template,
    animation_recipe: scene.animation_recipe,
    duration_sec: scene.duration_sec,
  },
  null,
  2,
)}

Problem details:
${JSON.stringify(frameFindings, null, 2)}

Original scene:
${JSON.stringify(scene, null, 2)}

Return strict JSON for only the repaired scene object. No markdown.
Rules:
- Keep visible labels shorter and more concrete.
- If looks_tiny or looks_sparse is true, use fewer labels, stronger main content, and template-specific data.
- If edge touching is true, reduce labels and avoid long text.
- Keep narration 12-18 words.
- Include the data object when the template supports it.
- Do not include code.`;
  await writeFile(path.join(artifactDir, `${scene.id}.repair_prompt.txt`), repairPrompt, "utf8");
  const repaired = normalizeSceneShape(await callGeminiJson([{ role: "user", content: repairPrompt }]));
  repaired.id = scene.id;
  repaired.class_name = scene.class_name;
  repaired.template = scene.template;
  repaired.animation_recipe = scene.animation_recipe;
  repaired.duration_sec = scene.duration_sec;
  await writeJson(path.join(artifactDir, `${scene.id}.repair_scene.json`), repaired);
  return repaired;
}

function normalizeSceneShape(value: unknown): SceneSpec {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate && typeof candidate === "object") return candidate as SceneSpec;
  throw new Error("Repair response is not an object");
}

async function renderScene(scene: SceneSpec, artifactDir: string) {
  const sourcePath = path.join(artifactDir, `${scene.id}.py`);
  const mediaDir = path.join(artifactDir, "media", scene.id);
  await mkdir(mediaDir, { recursive: true });
  const startedAt = performance.now();
  const result = await runCommand(
    "uv",
    ["run", "manim", "-ql", sourcePath, scene.class_name, "--media_dir", mediaDir],
    { cwd: ROOT, timeoutMs: 120_000 },
  );
  await writeFile(
    path.join(artifactDir, `${scene.id}.render.log`),
    `$ ${result.command}\n\n[stdout]\n${result.stdout}\n\n[stderr]\n${result.stderr}`,
    "utf8",
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Render failed for ${scene.id}\n${result.stderr || result.stdout}`);
  }
  const rendered = await findRenderedSceneMp4(mediaDir, scene.class_name);
  if (!rendered) throw new Error(`No rendered mp4 for ${scene.id}`);
  const outputPath = path.join(artifactDir, `${scene.id}.mp4`);
  await copyFile(rendered, outputPath);
  await normalizeDuration(outputPath, scene.duration_sec, artifactDir, scene.id);
  logStep(`render done ${scene.id} elapsed_ms=${elapsed(startedAt)}`);
  return { scene_id: scene.id, output_path: outputPath };
}

async function normalizeDuration(videoPath: string, targetSec: number, artifactDir: string, sceneId: string) {
  const current = await getVideoDurationSec(videoPath);
  if (!Number.isFinite(current) || Math.abs(current - targetSec) < 0.25) return;
  const delta = targetSec - current;
  const filter = current < targetSec ? `tpad=stop_mode=clone:stop_duration=${delta.toFixed(3)}` : `setpts=${(targetSec / current).toFixed(6)}*PTS`;
  const normalizedPath = path.join(artifactDir, `${sceneId}.normalized.mp4`);
  const result = await runCommand(
    "ffmpeg",
    ["-y", "-i", videoPath, "-vf", filter, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", normalizedPath],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Duration normalize failed for ${sceneId}\n${result.stderr || result.stdout}`);
  }
  await copyFile(normalizedPath, videoPath);
}

async function stitchScenes(renderedScenes: RenderedScene[], artifactDir: string) {
  const scenePaths = [...renderedScenes].sort((a, b) => a.scene_id.localeCompare(b.scene_id)).map((scene) => scene.output_path);
  const finalPath = path.join(artifactDir, "final_silent.mp4");
  const inputs = scenePaths.flatMap((scenePath) => ["-i", scenePath]);
  const resetFilters = scenePaths.map((_, index) => `[${index}:v]setpts=PTS-STARTPTS,fps=15[v${index}]`).join(";");
  const concatInputs = scenePaths.map((_, index) => `[v${index}]`).join("");
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      `${resetFilters};${concatInputs}concat=n=${scenePaths.length}:v=1:a=0[v]`,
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
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Stitch failed\n${result.stderr || result.stdout}`);
  }
  const finalStats = await stat(finalPath);
  if (finalStats.size <= 0) throw new Error("Final video is empty");
  return finalPath;
}

async function createContactSheet(videoPath: string, artifactDir: string) {
  const contactSheetPath = path.join(artifactDir, "contact_sheet.jpg");
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-i",
      videoPath,
      "-vf",
      "fps=1/3,scale=320:-1,tile=4x3",
      "-frames:v",
      "1",
      contactSheetPath,
    ],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Contact sheet failed\n${result.stderr || result.stdout}`);
  }
  return contactSheetPath;
}

async function createVisualQa(videoPath: string, artifactDir: string, durationSec: number): Promise<VisualQa> {
  const sampleTimes = [0.22, 0.5, 0.78].map((ratio) => Math.max(1, Math.min(durationSec - 1, durationSec * ratio)));
  const frames: VisualQaFrame[] = [];
  for (const [index, timestamp] of sampleTimes.entries()) {
    const framePath = path.join(artifactDir, `qa_frame_${String(index + 1).padStart(2, "0")}.png`);
    const extract = await runCommand(
      "ffmpeg",
      ["-y", "-ss", timestamp.toFixed(2), "-i", videoPath, "-frames:v", "1", "-update", "1", framePath],
      { cwd: ROOT, timeoutMs: 15_000 },
    );
    if (extract.exitCode !== 0 || extract.timedOut) {
      throw new Error(`QA frame extraction failed\n${extract.stderr || extract.stdout}`);
    }

    const size = await runCommand("magick", ["identify", "-format", "%w %h", framePath], { cwd: ROOT, timeoutMs: 10_000 });
    const trim = await runCommand(
      "magick",
      [framePath, "-alpha", "off", "-fuzz", "7%", "-trim", "-format", "%w %h %X %Y", "info:"],
      { cwd: ROOT, timeoutMs: 10_000 },
    );
    if (size.exitCode !== 0 || trim.exitCode !== 0 || size.timedOut || trim.timedOut) {
      throw new Error(`QA frame analysis failed\n${size.stderr || trim.stderr || size.stdout || trim.stdout}`);
    }

    const [width, height] = parseNumbers(size.stdout);
    const [trimWidth, trimHeight, trimX, trimY] = parseNumbers(trim.stdout);
    const centerHeight = Math.round(height * 0.62);
    const centerY = Math.round(height * 0.19);
    const centerTrim = await runCommand(
      "magick",
      [
        framePath,
        "-alpha",
        "off",
        "-crop",
        `${width}x${centerHeight}+0+${centerY}`,
        "+repage",
        "-fuzz",
        "7%",
        "-trim",
        "-format",
        "%w %h %X %Y",
        "info:",
      ],
      { cwd: ROOT, timeoutMs: 10_000 },
    );
    if (centerTrim.exitCode !== 0 || centerTrim.timedOut) {
      throw new Error(`QA center frame analysis failed\n${centerTrim.stderr || centerTrim.stdout}`);
    }

    const [centerTrimWidth, centerTrimHeight, centerTrimX, centerTrimY] = parseNumbers(centerTrim.stdout);
    const mainWidth = Math.round(width * 0.86);
    const mainHeight = Math.round(height * 0.58);
    const mainX = Math.round(width * 0.07);
    const mainY = Math.round(height * 0.2);
    const mainTrim = await runCommand(
      "magick",
      [
        framePath,
        "-alpha",
        "off",
        "-crop",
        `${mainWidth}x${mainHeight}+${mainX}+${mainY}`,
        "+repage",
        "-fuzz",
        "7%",
        "-trim",
        "-format",
        "%w %h %X %Y",
        "info:",
      ],
      { cwd: ROOT, timeoutMs: 10_000 },
    );
    if (mainTrim.exitCode !== 0 || mainTrim.timedOut) {
      throw new Error(`QA main frame analysis failed\n${mainTrim.stderr || mainTrim.stdout}`);
    }

    const [mainTrimWidth, mainTrimHeight] = parseNumbers(mainTrim.stdout);
    const centerContentCoverage = round((centerTrimWidth * centerTrimHeight) / (width * centerHeight), 4);
    const mainContentCoverage = round((mainTrimWidth * mainTrimHeight) / (mainWidth * mainHeight), 4);
    const marginPx = 6;
    const sceneIndex = Math.max(0, Math.min(2, Math.floor(timestamp / 10)));
    frames.push({
      timestamp_sec: Number(timestamp.toFixed(2)),
      scene_id: `scene_${String(sceneIndex + 1).padStart(3, "0")}`,
      frame_path: framePath,
      width,
      height,
      trim_width: trimWidth,
      trim_height: trimHeight,
      trim_x: trimX,
      trim_y: trimY,
      content_coverage: round((trimWidth * trimHeight) / (width * height), 4),
      center_content_coverage: centerContentCoverage,
      main_content_coverage: mainContentCoverage,
      center_touches_edge:
        centerTrimX <= marginPx ||
        centerTrimY <= marginPx ||
        centerTrimX + centerTrimWidth >= width - marginPx ||
        centerTrimY + centerTrimHeight >= centerHeight - marginPx,
      touches_edge:
        trimX <= marginPx ||
        trimY <= marginPx ||
        trimX + trimWidth >= width - marginPx ||
        trimY + trimHeight >= height - marginPx,
      looks_sparse: centerContentCoverage < 0.075 || mainContentCoverage < 0.05,
      looks_tiny: mainTrimWidth < width * 0.18 && mainTrimHeight < height * 0.13,
    });
  }

  const coverages = frames.map((frame) => frame.content_coverage);
  const centerCoverages = frames.map((frame) => frame.center_content_coverage);
  const mainCoverages = frames.map((frame) => frame.main_content_coverage);
  const sparseFrameCount = frames.filter((frame) => frame.looks_sparse).length;
  const tinyFrameCount = frames.filter((frame) => frame.looks_tiny).length;
  const edgeTouchCount = frames.filter((frame) => frame.touches_edge).length;
  const centerEdgeTouchCount = frames.filter((frame) => frame.center_touches_edge).length;
  return {
    frames,
    average_content_coverage: round(coverages.reduce((sum, value) => sum + value, 0) / coverages.length, 4),
    average_center_content_coverage: round(centerCoverages.reduce((sum, value) => sum + value, 0) / centerCoverages.length, 4),
    average_main_content_coverage: round(mainCoverages.reduce((sum, value) => sum + value, 0) / mainCoverages.length, 4),
    min_content_coverage: Math.min(...coverages),
    max_content_coverage: Math.max(...coverages),
    edge_touch_count: edgeTouchCount,
    center_edge_touch_count: centerEdgeTouchCount,
    sparse_frame_count: sparseFrameCount,
    tiny_frame_count: tinyFrameCount,
    warnings: [
      ...(edgeTouchCount > 0 ? [`${edgeTouchCount} sampled frame(s) touch the frame edge`] : []),
      ...(centerEdgeTouchCount > 0 ? [`${centerEdgeTouchCount} sampled frame(s) have center content touching the center crop edge`] : []),
      ...(sparseFrameCount > 0 ? [`${sparseFrameCount} sampled frame(s) look sparse in the main content area`] : []),
      ...(tinyFrameCount > 0 ? [`${tinyFrameCount} sampled frame(s) have very small main content`] : []),
    ],
  };
}

const SCENE_HELPERS_PY = String.raw`from manim import *
import numpy as np

BG = "#0B0F14"
PRIMARY_COLOR = "#3BA7FF"
SECONDARY_COLOR = "#45C46A"
ACCENT_COLOR = "#FF9F1C"
WARNING_COLOR = "#F4D35E"
TEXT_COLOR = "#F6F7FB"
MUTED_COLOR = "#8A94A6"

def setup_scene(scene):
    scene.camera.background_color = BG

def _scale_down_to(mobject, max_width=None, max_height=None):
    if max_width is not None and mobject.width > max_width and mobject.width > 0:
        mobject.scale_to_fit_width(max_width)
    if max_height is not None and mobject.height > max_height and mobject.height > 0:
        mobject.scale_to_fit_height(max_height)
    return mobject

def _scale_up_to_min(mobject, min_width=None, min_height=None, max_width=None, max_height=None):
    if mobject.width <= 0 or mobject.height <= 0:
        return mobject
    factor = 1
    if min_width is not None and mobject.width < min_width:
        factor = max(factor, min_width / mobject.width)
    if min_height is not None and mobject.height < min_height:
        factor = max(factor, min_height / mobject.height)
    if max_width is not None:
        factor = min(factor, max_width / mobject.width)
    if max_height is not None:
        factor = min(factor, max_height / mobject.height)
    if factor > 1:
        mobject.scale(factor)
    return mobject

def _edge_point(mobject, toward, pad=0.12):
    center = mobject.get_center()
    direction = toward - center
    norm = np.linalg.norm(direction)
    if norm <= 1e-6:
        return center
    unit = direction / norm
    return mobject.get_boundary_point(unit) + unit * pad

def _set_family_z(mobject, z_index):
    for member in mobject.get_family():
        member.set_z_index(z_index)
    return mobject

def make_safe_arrow(start_mobject, end_mobject, color=MUTED_COLOR, stroke_width=4, pad=0.16, buff=0.06):
    start = _edge_point(start_mobject, end_mobject.get_center(), pad=pad)
    end = _edge_point(end_mobject, start_mobject.get_center(), pad=pad)
    arrow = Arrow(start, end, color=color, stroke_width=stroke_width, buff=buff)
    arrow.set_z_index(1)
    return arrow

def make_safe_curved_arrow(start_mobject, end_mobject, color=MUTED_COLOR, stroke_width=4, pad=0.22, angle=-TAU / 5):
    start = _edge_point(start_mobject, end_mobject.get_center(), pad=pad)
    end = _edge_point(end_mobject, start_mobject.get_center(), pad=pad)
    arrow = CurvedArrow(start, end, angle=angle, color=color, stroke_width=stroke_width)
    arrow.set_z_index(1)
    return arrow

def layer_relationship_group(nodes, connectors):
    _set_family_z(connectors, 1)
    _set_family_z(nodes, 3)
    return VGroup(nodes, connectors)

def make_title(text):
    title = Text(str(text), font="Menlo", font_size=30, color=TEXT_COLOR)
    _scale_down_to(title, max_width=9.8)
    return title.to_edge(UP, buff=0.24)

def make_subtitle(text):
    subtitle = Text(str(text), font="Menlo", font_size=20, color=TEXT_COLOR)
    _scale_down_to(subtitle, max_width=10.45, max_height=0.34)
    bar = RoundedRectangle(width=11.35, height=0.72, corner_radius=0.08, stroke_width=0, fill_color=BLACK, fill_opacity=0.58)
    group = VGroup(bar, subtitle)
    subtitle.move_to(bar)
    return group.to_edge(DOWN, buff=0.16)

def make_label(text, color=TEXT_COLOR, font_size=28):
    return MathTex(str(text), color=color, font_size=font_size)

def make_formula(expression, scale=0.85):
    return MathTex(str(expression), color=TEXT_COLOR).scale(scale)

def PulseMobject(mobject, color=WARNING_COLOR):
    return AnimationGroup(
        Indicate(mobject, color=color, scale_factor=1.05),
        Circumscribe(mobject, color=color, time_width=0.6),
        lag_ratio=0.15,
    )

def UpdateTrace(trace, path, dot):
    def updater(mobject, alpha):
        mobject.pointwise_become_partial(path.copy().set_color(ACCENT_COLOR).set_stroke(width=6), 0, alpha)
        dot.move_to(path.point_from_proportion(alpha))
    return UpdateFromAlphaFunc(trace, updater)

def validate_layout(mobject, max_width=9.2, max_height=2.85):
    if mobject.width > max_width + 0.1:
        raise ValueError("layout too wide")
    if mobject.height > max_height + 0.1:
        raise ValueError("layout too tall")
    if mobject.get_left()[0] < -6.35 or mobject.get_right()[0] > 6.35:
        raise ValueError("layout outside horizontal bounds")
    if mobject.get_bottom()[1] < -2.6 or mobject.get_top()[1] > 2.6:
        raise ValueError("layout outside vertical bounds")
    return mobject

def safe_center_layout(items, direction=RIGHT, buff=0.35, max_width=8.8, max_height=2.75, min_width=5.8, min_height=1.65):
    should_arrange = not isinstance(items, Mobject)
    group = items if isinstance(items, Mobject) else VGroup(*items)
    if should_arrange and len(group.submobjects) > 1:
        group.arrange(direction, buff=buff)
    _scale_down_to(group, max_width=max_width, max_height=max_height)
    _scale_up_to_min(group, min_width=min_width, min_height=min_height, max_width=max_width, max_height=max_height)
    group.move_to(ORIGIN)
    validate_layout(group, max_width=max_width, max_height=max_height)
    return group

def callout_stack(labels, colors=None):
    palette = colors or [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR]
    items = []
    for index, label in enumerate(labels[:4]):
        item = Text(str(label), font="Menlo", font_size=22, color=palette[index % len(palette)])
        _scale_down_to(item, max_width=3.0, max_height=0.34)
        items.append(item)
    return VGroup(*items).arrange(DOWN, aligned_edge=LEFT, buff=0.15)

def make_topic_pill(label, color, width=2.0):
    pill = RoundedRectangle(width=width, height=0.78, corner_radius=0.12, stroke_color=color, stroke_width=3.5, fill_color=color, fill_opacity=0.28)
    text = Text(str(label), font="Menlo", font_size=24, color=TEXT_COLOR)
    _scale_down_to(text, max_width=width - 0.25, max_height=0.44)
    text.move_to(pill)
    group = VGroup(pill, text)
    _set_family_z(group, 3)
    return group

def make_orbit_terms(focus_label, labels):
    focus = make_topic_pill(focus_label, PRIMARY_COLOR, width=3.2)
    positions = [UP * 1.02 + RIGHT * 2.65, DOWN * 1.02 + RIGHT * 2.65, LEFT * 2.85]
    colors = [SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    terms = VGroup(*[
        make_topic_pill(label, colors[index % len(colors)], width=2.2).move_to(positions[index])
        for index, label in enumerate(labels[:3])
    ])
    connectors = VGroup(*[
        DashedLine(_edge_point(focus, term.get_center(), pad=0.05), _edge_point(term, focus.get_center(), pad=0.05), color=MUTED_COLOR, stroke_width=2.5, dash_length=0.08)
        for term in terms
    ])
    _set_family_z(connectors, 1)
    _set_family_z(VGroup(focus, terms), 3)
    diagram = VGroup(focus, terms, connectors)
    return safe_center_layout(diagram, max_width=8.6, max_height=2.75, min_width=6.4, min_height=2.15)

def make_process_flow(labels):
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    boxes = [
        make_topic_pill(label, colors[index % len(colors)], width=2.25)
        for index, label in enumerate(labels[:4])
    ]
    boxes_group = VGroup(*boxes).arrange(RIGHT, buff=0.72)
    arrows = VGroup(*[
        make_safe_arrow(boxes[index], boxes[index + 1], color=MUTED_COLOR, stroke_width=4, pad=0.08, buff=0.04)
        for index in range(len(boxes) - 1)
    ])
    row = VGroup(boxes_group, arrows)
    _set_family_z(arrows, 1)
    _set_family_z(boxes_group, 3)
    return safe_center_layout(row, max_width=8.8, max_height=2.5, min_width=6.8, min_height=1.25)

def make_comparison_panel(title, items, color):
    frame = RoundedRectangle(width=3.35, height=2.05, corner_radius=0.08, stroke_color=color, stroke_width=3.5, fill_color=color, fill_opacity=0.08)
    title_text = Text(str(title), font="Menlo", font_size=22, color=color)
    _scale_down_to(title_text, max_width=2.85)
    bullets = VGroup(*[
        Text(str(item), font="Menlo", font_size=19, color=TEXT_COLOR)
        for item in items[:3]
    ]).arrange(DOWN, aligned_edge=LEFT, buff=0.12)
    _scale_down_to(bullets, max_width=2.75, max_height=1.1)
    content = VGroup(title_text, bullets).arrange(DOWN, buff=0.18)
    content.move_to(frame)
    return VGroup(frame, content)

def two_column_layout(left, right):
    return safe_center_layout([left, right], direction=RIGHT, buff=0.65, max_width=8.8, max_height=2.7, min_width=6.8, min_height=1.9)

def make_part_to_whole(parts, whole_label):
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    boxes = [
        make_topic_pill(part, colors[index % len(colors)], width=2.05)
        for index, part in enumerate(parts[:4])
    ]
    part_boxes = VGroup(*boxes)
    if len(boxes) > 3:
        part_boxes.arrange_in_grid(rows=2, cols=2, buff=(0.16, 0.18))
    else:
        part_boxes.arrange(RIGHT, buff=0.14)
    whole = make_topic_pill(whole_label, WARNING_COLOR, width=3.0)
    row_nodes = VGroup(part_boxes, whole).arrange(RIGHT, buff=0.95)
    arrow = make_safe_arrow(part_boxes, whole, color=MUTED_COLOR, stroke_width=4, pad=0.08, buff=0.04)
    row = VGroup(part_boxes, arrow, whole)
    _set_family_z(arrow, 1)
    _set_family_z(row_nodes, 3)
    _scale_down_to(row, max_width=8.6, max_height=2.05)
    return row

def make_trend_graph(x_label, y_label, takeaway, trend="up"):
    axes = Axes(
        x_range=[0, 4, 1],
        y_range=[0, 3, 1],
        x_length=5.8,
        y_length=2.35,
        tips=False,
        axis_config={"color": MUTED_COLOR, "stroke_width": 2, "include_ticks": False},
    )
    x_text = Text(str(x_label), font="Menlo", font_size=16, color=MUTED_COLOR).next_to(axes.x_axis, DOWN, buff=0.08)
    y_text = Text(str(y_label), font="Menlo", font_size=16, color=MUTED_COLOR).next_to(axes.y_axis, LEFT, buff=0.08)
    if trend == "down":
        points = [
            axes.c2p(0.2, 2.55),
            axes.c2p(1.35, 2.0),
            axes.c2p(2.55, 1.15),
            axes.c2p(3.75, 0.5),
        ]
    elif trend == "flat":
        points = [
            axes.c2p(0.2, 1.45),
            axes.c2p(1.35, 1.52),
            axes.c2p(2.55, 1.48),
            axes.c2p(3.75, 1.54),
        ]
    else:
        points = [
            axes.c2p(0.2, 0.35),
            axes.c2p(1.35, 0.85),
            axes.c2p(2.55, 1.7),
            axes.c2p(3.75, 2.55),
        ]
    curve = VMobject(color=ACCENT_COLOR, stroke_width=6)
    curve.set_points_smoothly(points)
    label = make_topic_pill(takeaway, WARNING_COLOR, width=2.8).next_to(axes, RIGHT, buff=0.42)
    graph = VGroup(axes, curve, label, x_text, y_text)
    return safe_center_layout(graph, max_width=8.8, max_height=2.75, min_width=6.6, min_height=2.0)

def make_moving_dot_graph(x_label, y_label, takeaway, trend="up"):
    axes = Axes(
        x_range=[0, 4, 1],
        y_range=[0, 3, 1],
        x_length=5.8,
        y_length=2.35,
        tips=False,
        axis_config={"color": MUTED_COLOR, "stroke_width": 2, "include_ticks": False},
    )
    x_text = Text(str(x_label), font="Menlo", font_size=16, color=MUTED_COLOR).next_to(axes.x_axis, DOWN, buff=0.08)
    y_text = Text(str(y_label), font="Menlo", font_size=16, color=MUTED_COLOR).next_to(axes.y_axis, LEFT, buff=0.08)
    if trend == "down":
        points = [axes.c2p(0.2, 2.55), axes.c2p(1.35, 2.0), axes.c2p(2.55, 1.15), axes.c2p(3.75, 0.5)]
    elif trend == "flat":
        points = [axes.c2p(0.2, 1.45), axes.c2p(1.35, 1.52), axes.c2p(2.55, 1.48), axes.c2p(3.75, 1.54)]
    else:
        points = [axes.c2p(0.2, 0.35), axes.c2p(1.35, 0.85), axes.c2p(2.55, 1.7), axes.c2p(3.75, 2.55)]
    path = VMobject(color=MUTED_COLOR, stroke_width=4)
    path.set_points_smoothly(points)
    dot = Dot(points[0], radius=0.08, color=ACCENT_COLOR)
    trace = path.copy().set_color(ACCENT_COLOR).set_stroke(width=6)
    trace.pointwise_become_partial(path, 0, 0.001)
    label = make_topic_pill(takeaway, WARNING_COLOR, width=2.8).next_to(axes, RIGHT, buff=0.42)
    graph = VGroup(axes, path, dot, trace, label, x_text, y_text)
    return safe_center_layout(graph, max_width=8.8, max_height=2.75, min_width=6.6, min_height=2.0)

def make_equation_transform(start_formula, end_formula, notes):
    start = make_formula(start_formula, scale=0.9)
    end = make_formula(end_formula, scale=1.05)
    arrow = Arrow(UP * 0.18, DOWN * 0.18, color=ACCENT_COLOR, buff=0, stroke_width=4, max_tip_length_to_length_ratio=0.45)
    note_items = callout_stack(notes, colors=[PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR])
    _scale_down_to(note_items, max_width=3.3, max_height=1.1)
    formula_column = VGroup(start, arrow, end).arrange(DOWN, buff=0.2)
    note_items.next_to(formula_column, RIGHT, buff=0.72)
    group = VGroup(start, arrow, end, note_items)
    _set_family_z(group, 3)
    return safe_center_layout(group, max_width=8.5, max_height=2.65, min_width=5.0, min_height=1.75)

def make_number_line_tracker(labels, takeaway):
    line = NumberLine(
        x_range=[-3, 3, 1],
        length=6.3,
        include_numbers=True,
        font_size=18,
        color=MUTED_COLOR,
        decimal_number_config={"color": MUTED_COLOR},
    )
    direction_text = " ".join([str(item).lower() for item in labels])
    moving_left = ("left" in direction_text) or ("negative" in direction_text) or ("subtract" in direction_text)
    start = line.n2p(2 if moving_left else -2)
    end = line.n2p(-2 if moving_left else 2)
    path = Line(start, end, color=ACCENT_COLOR, stroke_width=6)
    marker_dot = Dot(start, radius=0.11, color=WARNING_COLOR)
    marker_tag = Text(str(labels[-1] if labels else "Result"), font="Menlo", font_size=18, color=WARNING_COLOR).next_to(marker_dot, UP, buff=0.14)
    _scale_down_to(marker_tag, max_width=1.8, max_height=0.28)
    marker = VGroup(marker_dot, marker_tag)
    step_labels = callout_stack(labels[:3], colors=[PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR])
    step_labels.next_to(line, RIGHT, buff=0.64)
    label = make_topic_pill(takeaway, WARNING_COLOR, width=2.75).scale(0.78).next_to(line, UP, buff=0.55)
    graph = VGroup(line, step_labels, marker, path, label)
    _set_family_z(VGroup(marker, label, step_labels), 3)
    path.set_z_index(2)
    return safe_center_layout(graph, max_width=8.7, max_height=2.7, min_width=6.7, min_height=1.95)

def make_angle_geometry(takeaway, facts):
    vertex = LEFT * 1.75 + DOWN * 0.65
    ray_a = Line(vertex, vertex + RIGHT * 3.15, color=TEXT_COLOR, stroke_width=5)
    ray_b = Line(vertex, vertex + RIGHT * 2.45 + UP * 1.55, color=TEXT_COLOR, stroke_width=5)
    rays = VGroup(ray_a, ray_b, Dot(vertex, radius=0.08, color=WARNING_COLOR))
    arc = Arc(radius=0.75, start_angle=0, angle=0.56, color=WARNING_COLOR, stroke_width=7).move_arc_center_to(vertex)
    label = make_topic_pill(takeaway, WARNING_COLOR, width=2.6).scale(0.82).next_to(arc, RIGHT, buff=0.32)
    fact_items = callout_stack(facts, colors=[PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR])
    fact_items.next_to(VGroup(rays, arc, label), RIGHT, buff=0.68)
    group = VGroup(rays, arc, label, fact_items)
    _set_family_z(VGroup(label, fact_items), 3)
    return safe_center_layout(group, max_width=8.6, max_height=2.7, min_width=6.1, min_height=2.0)

def make_table_matrix(rows, columns, takeaway):
    row_count = min(max(len(rows), 2), 3)
    col_count = min(max(len(columns), 2), 3)
    cell_w = 1.48
    cell_h = 0.54
    grid_lines = VGroup()
    for r in range(row_count + 1):
        y = (row_count / 2 - r) * cell_h
        grid_lines.add(Line(LEFT * (col_count * cell_w / 2) + UP * y, RIGHT * (col_count * cell_w / 2) + UP * y, color=MUTED_COLOR, stroke_width=2))
    for c in range(col_count + 1):
        x = (c - col_count / 2) * cell_w
        grid_lines.add(Line(UP * (row_count * cell_h / 2) + RIGHT * x, DOWN * (row_count * cell_h / 2) + RIGHT * x, color=MUTED_COLOR, stroke_width=2))
    row_labels = VGroup()
    for r in range(row_count):
        text = Text(str(rows[r]), font="Menlo", font_size=17, color=PRIMARY_COLOR)
        _scale_down_to(text, max_width=1.15, max_height=0.25)
        text.next_to(grid_lines, LEFT, buff=0.22).shift(DOWN * ((r - (row_count - 1) / 2) * cell_h))
        row_labels.add(text)
    col_labels = VGroup()
    for c in range(col_count):
        text = Text(str(columns[c]), font="Menlo", font_size=16, color=SECONDARY_COLOR)
        _scale_down_to(text, max_width=1.05, max_height=0.24)
        x = (c - (col_count - 1) / 2) * cell_w
        text.move_to(UP * (row_count * cell_h / 2 + 0.34) + RIGHT * x)
        col_labels.add(text)
    values = VGroup()
    for r in range(row_count):
        for c in range(col_count):
            value = Text("*", font="Menlo", font_size=26, color=[TEXT_COLOR, ACCENT_COLOR, WARNING_COLOR][(r + c) % 3])
            x = (c - (col_count - 1) / 2) * cell_w
            y = ((row_count - 1) / 2 - r) * cell_h
            value.move_to(RIGHT * x + UP * y)
            values.add(value)
    highlight = SurroundingRectangle(values[-1], color=WARNING_COLOR, buff=0.14, stroke_width=4)
    takeaway_box = make_topic_pill(takeaway, WARNING_COLOR, width=2.7).scale(0.78).next_to(grid_lines, RIGHT, buff=0.72)
    table = VGroup(grid_lines, row_labels, col_labels, values, highlight, takeaway_box)
    _set_family_z(VGroup(row_labels, col_labels, values, highlight, takeaway_box), 3)
    return safe_center_layout(table, max_width=8.7, max_height=2.7, min_width=6.4, min_height=1.9)

def make_stepwise_proof(steps, conclusion_text):
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    boxes = VGroup(*[
        make_topic_pill(step, colors[index % len(colors)], width=1.85)
        for index, step in enumerate(steps[:4])
    ]).arrange(RIGHT, buff=0.48)
    arrows = VGroup(*[
        make_safe_arrow(boxes[index], boxes[index + 1], color=MUTED_COLOR, stroke_width=3.5, pad=0.05, buff=0.04)
        for index in range(len(boxes) - 1)
    ])
    conclusion_pill = make_topic_pill(conclusion_text, WARNING_COLOR, width=3.35).next_to(boxes, DOWN, buff=0.46)
    down_arrow = Arrow(boxes.get_bottom() + DOWN * 0.04, conclusion_pill.get_top() + UP * 0.04, color=WARNING_COLOR, stroke_width=4, buff=0.04)
    conclusion = VGroup(down_arrow, conclusion_pill)
    group = VGroup(boxes, arrows, conclusion)
    _set_family_z(VGroup(boxes, conclusion_pill), 3)
    _set_family_z(VGroup(arrows, down_arrow), 1)
    return safe_center_layout(group, max_width=8.8, max_height=2.7, min_width=6.7, min_height=2.0)

def make_timeline(events, takeaway):
    count = min(max(len(events), 3), 4)
    axis = Line(LEFT * 3.45, RIGHT * 3.45, color=MUTED_COLOR, stroke_width=4)
    nodes = VGroup()
    labels = VGroup()
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    for index in range(count):
        alpha = 0 if count == 1 else index / (count - 1)
        point = axis.point_from_proportion(alpha)
        dot = Dot(point, radius=0.1, color=colors[index % len(colors)])
        stem = Line(point, point + (UP if index % 2 == 0 else DOWN) * 0.42, color=colors[index % len(colors)], stroke_width=3)
        text = Text(str(events[index]), font="Menlo", font_size=18, color=TEXT_COLOR)
        _scale_down_to(text, max_width=1.8, max_height=0.3)
        text.next_to(stem, UP if index % 2 == 0 else DOWN, buff=0.12)
        nodes.add(VGroup(dot, stem))
        labels.add(text)
    takeaway_box = make_topic_pill(takeaway, WARNING_COLOR, width=2.75).scale(0.78).next_to(axis, DOWN, buff=0.78)
    group = VGroup(axis, nodes, labels, takeaway_box)
    _set_family_z(VGroup(nodes, labels, takeaway_box), 3)
    return safe_center_layout(group, max_width=8.8, max_height=2.7, min_width=6.8, min_height=1.95)

def _value_height(label, index, count):
    text = str(label).lower()
    match = None
    import re
    found = re.search(r"\d+(?:\.\d+)?", text)
    if found:
        match = float(found.group(0))
    if match is None:
        keywords = {"low": 1.0, "small": 1.0, "medium": 1.65, "mid": 1.65, "high": 2.35, "large": 2.35}
        match = next((value for key, value in keywords.items() if key in text), None)
    if match is None:
        return 0.85 + (index + 1) * (1.45 / max(count, 1))
    return 0.75 + min(max(match, 0), 100) / 100 * 1.75 if match > 3 else min(max(match, 0.7), 2.5)

def make_bar_comparison(categories, values, takeaway):
    count = min(max(len(categories), 3), 3)
    baseline = Line(LEFT * 3.2, RIGHT * 3.2, color=MUTED_COLOR, stroke_width=3)
    y_axis = Line(baseline.get_start(), baseline.get_start() + UP * 2.55, color=MUTED_COLOR, stroke_width=3)
    bars = VGroup()
    labels = VGroup()
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR]
    for index in range(count):
        height = _value_height(values[index] if index < len(values) else "", index, count)
        bar = Rectangle(width=0.78, height=height, stroke_color=colors[index], stroke_width=3, fill_color=colors[index], fill_opacity=0.52)
        x = -1.75 + index * 1.75
        bar.move_to(RIGHT * x + UP * (height / 2))
        label = Text(str(categories[index]), font="Menlo", font_size=17, color=TEXT_COLOR)
        _scale_down_to(label, max_width=1.35, max_height=0.28)
        label.next_to(bar, DOWN, buff=0.16)
        value_label = Text(str(values[index]) if index < len(values) else "", font="Menlo", font_size=16, color=colors[index])
        _scale_down_to(value_label, max_width=1.2, max_height=0.24)
        value_label.next_to(bar, UP, buff=0.12)
        bars.add(bar)
        labels.add(VGroup(label, value_label))
    takeaway_box = make_topic_pill(takeaway, WARNING_COLOR, width=2.75).scale(0.78).next_to(bars, RIGHT, buff=0.7)
    group = VGroup(VGroup(baseline, y_axis), bars, labels, takeaway_box)
    _set_family_z(VGroup(bars, labels, takeaway_box), 3)
    return safe_center_layout(group, max_width=8.8, max_height=2.8, min_width=6.7, min_height=2.25)

def make_layered_diagram(layers, takeaway):
    count = min(max(len(layers), 3), 4)
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    layer_group = VGroup()
    for index in range(count):
        width = 5.2 - index * 0.72
        height = 2.35 - index * 0.36
        rect = RoundedRectangle(width=width, height=height, corner_radius=0.12, stroke_color=colors[index], stroke_width=4, fill_color=colors[index], fill_opacity=0.08)
        rect.move_to(ORIGIN)
        layer_group.add(rect)
    labels = VGroup()
    for index in range(count):
        text = Text(str(layers[index]), font="Menlo", font_size=18, color=colors[index])
        _scale_down_to(text, max_width=1.75, max_height=0.27)
        labels.add(text)
    labels.arrange(DOWN, aligned_edge=LEFT, buff=0.16).next_to(layer_group, RIGHT, buff=0.5)
    takeaway_box = make_topic_pill(takeaway, WARNING_COLOR, width=2.8).scale(0.78).next_to(layer_group, DOWN, buff=0.32)
    group = VGroup(layer_group, labels, takeaway_box)
    _set_family_z(VGroup(labels, takeaway_box), 3)
    return safe_center_layout(group, max_width=8.7, max_height=2.8, min_width=6.4, min_height=2.15)

def make_network_map(nodes, links, takeaway):
    labels = nodes[:4]
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    positions = [ORIGIN, LEFT * 2.6 + UP * 1.05, RIGHT * 2.6 + UP * 1.05, DOWN * 1.35]
    node_group = VGroup()
    for index, label in enumerate(labels):
        node = make_topic_pill(label, colors[index % len(colors)], width=2.15 if index else 2.45).move_to(positions[index])
        node_group.add(node)
    edge_pairs = [(0, 1), (0, 2), (0, 3)]
    if len(labels) == 4:
        edge_pairs.append((1, 3))
        edge_pairs.append((2, 3))
    edge_group = VGroup()
    for start_index, end_index in edge_pairs:
        if start_index < len(node_group) and end_index < len(node_group):
            edge_group.add(make_safe_arrow(node_group[start_index], node_group[end_index], color=MUTED_COLOR, stroke_width=3.5, pad=0.07, buff=0.04))
    link_labels = VGroup()
    for index, text in enumerate(links[:3]):
        label = Text(str(text), font="Menlo", font_size=15, color=MUTED_COLOR)
        _scale_down_to(label, max_width=1.35, max_height=0.22)
        if index < len(edge_group):
            label.move_to(edge_group[index].get_center() + UP * 0.12)
        link_labels.add(label)
    takeaway_box = make_topic_pill(takeaway, WARNING_COLOR, width=2.8).scale(0.76).next_to(node_group, DOWN, buff=0.34)
    group = VGroup(node_group, edge_group, link_labels, takeaway_box)
    _set_family_z(edge_group, 1)
    _set_family_z(VGroup(node_group, link_labels, takeaway_box), 3)
    return safe_center_layout(group, max_width=8.8, max_height=2.8, min_width=6.7, min_height=2.2)

def make_cycle_loop(labels):
    colors = [PRIMARY_COLOR, SECONDARY_COLOR, ACCENT_COLOR, WARNING_COLOR]
    count = min(max(len(labels), 3), 4)
    positions = [UP * 1.05, RIGHT * 2.15, DOWN * 1.05, LEFT * 2.15]
    if count == 3:
        positions = [UP * 1.15, RIGHT * 1.9 + DOWN * 0.82, LEFT * 1.9 + DOWN * 0.82]
    nodes = VGroup(*[
        make_topic_pill(labels[index], colors[index % len(colors)], width=2.15).move_to(positions[index])
        for index in range(count)
    ])
    arrows = VGroup()
    for index in range(count):
        current_node = nodes[index]
        next_node = nodes[(index + 1) % count]
        arrows.add(make_safe_curved_arrow(current_node, next_node, color=MUTED_COLOR, stroke_width=4, pad=0.22, angle=-TAU / 5))
    _set_family_z(arrows, 1)
    _set_family_z(nodes, 3)
    loop = VGroup(nodes, arrows)
    return safe_center_layout(loop, max_width=8.0, max_height=2.75, min_width=5.8, min_height=2.2)

def make_force_vector_diagram(object_label, force_label, mass_label, acceleration_label, formula):
    body_box = RoundedRectangle(width=2.35, height=1.25, corner_radius=0.1, stroke_color=TEXT_COLOR, stroke_width=3.5, fill_color=PRIMARY_COLOR, fill_opacity=0.18)
    body_text = Text(str(object_label), font="Menlo", font_size=20, color=TEXT_COLOR)
    _scale_down_to(body_text, max_width=2.0, max_height=0.35)
    body_text.move_to(body_box)
    mass_tag = make_topic_pill(mass_label, SECONDARY_COLOR, width=1.8).scale(0.72).next_to(body_box, DOWN, buff=0.18)
    body = VGroup(body_box, body_text, mass_tag)

    force_arrow = Arrow(body_box.get_left() + LEFT * 1.75, body_box.get_left() + LEFT * 0.3, color=WARNING_COLOR, stroke_width=7, buff=0)
    force_text = Text(str(force_label), font="Menlo", font_size=20, color=WARNING_COLOR).next_to(force_arrow, DOWN, buff=0.16)
    _scale_down_to(force_text, max_width=2.0)
    force = VGroup(force_arrow, force_text)

    accel_arrow = Arrow(body_box.get_right() + RIGHT * 0.3, body_box.get_right() + RIGHT * 1.95, color=ACCENT_COLOR, stroke_width=7, buff=0)
    accel_text = Text(str(acceleration_label), font="Menlo", font_size=20, color=ACCENT_COLOR).next_to(accel_arrow, DOWN, buff=0.16)
    _scale_down_to(accel_text, max_width=2.0)
    acceleration = VGroup(accel_arrow, accel_text)

    formula_text = make_formula(formula, scale=0.78).next_to(body, UP, buff=0.34)
    diagram = VGroup(body, force, acceleration, formula_text)
    return safe_center_layout(diagram, max_width=8.8, max_height=2.7, min_width=6.6, min_height=2.0)

def make_supply_demand_graph(x_label, y_label, supply_label, demand_label, equilibrium_label):
    axes = Axes(
        x_range=[0, 5, 1],
        y_range=[0, 5, 1],
        x_length=5.45,
        y_length=2.75,
        tips=False,
        axis_config={"color": MUTED_COLOR, "stroke_width": 2, "include_ticks": False},
    )
    x_text = Text(str(x_label), font="Menlo", font_size=15, color=MUTED_COLOR).next_to(axes.x_axis, DOWN, buff=0.08)
    y_text = Text(str(y_label), font="Menlo", font_size=15, color=MUTED_COLOR).next_to(axes.y_axis, LEFT, buff=0.08)
    demand = Line(axes.c2p(0.7, 4.25), axes.c2p(4.35, 1.0), color=PRIMARY_COLOR, stroke_width=6)
    supply = Line(axes.c2p(0.7, 0.9), axes.c2p(4.35, 4.15), color=SECONDARY_COLOR, stroke_width=6)
    intersection = axes.c2p(2.55, 2.48)
    dot = Dot(intersection, radius=0.1, color=WARNING_COLOR)
    v_line = DashedLine(axes.c2p(2.55, 0), intersection, color=WARNING_COLOR, stroke_width=2.5, dash_length=0.08)
    h_line = DashedLine(axes.c2p(0, 2.48), intersection, color=WARNING_COLOR, stroke_width=2.5, dash_length=0.08)
    demand_text = Text(str(demand_label), font="Menlo", font_size=18, color=PRIMARY_COLOR).next_to(demand.get_start(), UP, buff=0.1)
    supply_text = Text(str(supply_label), font="Menlo", font_size=18, color=SECONDARY_COLOR).next_to(supply.get_end(), UP, buff=0.1)
    equilibrium = make_topic_pill(equilibrium_label, WARNING_COLOR, width=2.7).scale(0.82).next_to(dot, RIGHT, buff=0.3)
    graph = VGroup(axes, supply, demand, VGroup(dot, v_line, h_line, equilibrium), x_text, y_text, supply_text, demand_text)
    return safe_center_layout(graph, max_width=8.8, max_height=2.8, min_width=6.7, min_height=2.15)

def formula_below_layout(visual, formula):
    _scale_down_to(visual, max_width=5.6, max_height=1.45)
    _scale_down_to(formula, max_width=5.6, max_height=0.6)
    return safe_center_layout([visual, formula], direction=DOWN, buff=0.25, max_width=6.8, max_height=2.35, min_width=4.0, min_height=1.35)

def area_square(label, color, side=0.9):
    square = Square(side_length=side, color=color, stroke_width=4, fill_color=color, fill_opacity=0.72)
    text = make_label(label, TEXT_COLOR, 24)
    text.move_to(square)
    return VGroup(square, text)

def make_right_angle_marker(corner=ORIGIN, size=0.28, color=WARNING_COLOR):
    a = Line(corner + RIGHT * size, corner + RIGHT * size + UP * size, color=color, stroke_width=4)
    b = Line(corner + RIGHT * size + UP * size, corner + UP * size, color=color, stroke_width=4)
    return VGroup(a, b)

def fadeout_all(scene, run_time=0.35):
    if scene.mobjects:
        scene.play(FadeOut(Group(*scene.mobjects)), run_time=run_time)
`;

async function findRenderedSceneMp4(dir: string, className: string): Promise<string | undefined> {
  const files = await walk(dir);
  return files.find((file) => file.endsWith(`${className}.mp4`) && !file.includes("partial_movie_files"));
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await walk(fullPath)));
    else result.push(fullPath);
  }
  return result;
}

async function runCommand(command: string, args: string[], options: { cwd: string; timeoutMs: number }): Promise<CommandResult> {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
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
      resolve({ command: [command, ...args].join(" "), exitCode, stdout, stderr, elapsedMs: elapsed(startedAt), timedOut });
    });
  });
}

async function getVideoDurationSec(videoPath: string): Promise<number> {
  const result = await runCommand(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", videoPath],
    { cwd: ROOT, timeoutMs: 10_000 },
  );
  return Number.parseFloat(result.stdout.trim());
}

async function writeJson(filePath: string, value: unknown) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function copyFile(source: string, target: string) {
  await writeFile(target, await readFile(source));
}

function parseJsonObject(content: string): unknown {
  const trimmed = content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const jsonObject = extractFirstJsonObject(trimmed);
    if (jsonObject) return JSON.parse(jsonObject);
    throw new Error(`Could not parse JSON content:\n${content}`);
  }
}

function extractFirstJsonObject(value: string) {
  const start = value.indexOf("{");
  if (start < 0) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < value.length; index += 1) {
    const char = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    if (depth === 0) return value.slice(start, index + 1);
  }
  return undefined;
}

function py(value: string | undefined) {
  return JSON.stringify(value || "");
}

function parseNumbers(value: string) {
  return value
    .trim()
    .split(/\s+/)
    .map((item) => Number.parseFloat(item.replace(/^\+/, "")));
}

function round(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function elapsed(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

function slugify(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || "video";
}

function logStep(message: string) {
  const elapsedSeconds = ((performance.now() - SCRIPT_STARTED_AT) / 1000).toFixed(1).padStart(6, " ");
  console.log(`[+${elapsedSeconds}s] ${message}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
