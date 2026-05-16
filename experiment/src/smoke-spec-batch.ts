import "dotenv/config";

import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

type CommandResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
};

type BatchResult = {
  prompt: string;
  ok: boolean;
  elapsed_ms: number;
  artifact_dir?: string;
  final_video?: string;
  contact_sheet?: string;
  templates?: string[];
  expected_templates?: string[];
  missing_expected_templates?: string[];
  total_elapsed_ms?: number;
  spec_elapsed_ms?: number;
  parallel_render_elapsed_ms?: number;
  repair_elapsed_ms?: number;
  repaired_scene_ids?: string[];
  render_repair_elapsed_ms?: number;
  render_repaired_scene_ids?: string[];
  average_content_coverage?: number;
  average_center_content_coverage?: number;
  average_main_content_coverage?: number;
  edge_touch_count?: number;
  center_edge_touch_count?: number;
  sparse_frame_count?: number;
  tiny_frame_count?: number;
  warnings?: string[];
  error?: string;
};

const ROOT = process.cwd();
const DEFAULT_PROMPTS = [
  "Create a clear 30-second Manim explanation of the Pythagorean theorem for a high-school learner.",
  "Create a clear 30-second Manim explanation of adding negative integers on a number line for a middle-school learner.",
  "Create a clear 30-second Manim explanation of complementary angles adding to 90 degrees for a middle-school learner.",
  "Create a clear 30-second Manim explanation comparing renewable energy sources by output using bars for a high-school learner.",
  "Create a clear 30-second Manim explanation of the layers of the Earth for a middle-school learner.",
  "Create a clear 30-second Manim explanation of an ecosystem food web as connected components for a middle-school learner.",
  "Create a clear 30-second Manim proof explanation of why the sum of the first n odd numbers equals n squared for a high-school learner.",
  "Create a clear 30-second Manim explanation of supply and demand for coffee prices for a high-school learner.",
  "Create a clear 30-second Manim explanation using a table to compare solids liquids and gases for a middle-school learner.",
  "Create a clear 30-second Manim explanation of the timeline of the water cycle stages for a middle-school learner.",
];

async function main() {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing from .env");

  const prompts = getPrompts();
  const batchDir = path.join(ROOT, "artifacts", `spec-batch-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(batchDir, { recursive: true });

  console.log(`Batch start examples=${prompts.length}`);
  console.log(`Batch artifacts: ${batchDir}`);

  const results: BatchResult[] = [];
  for (const [index, prompt] of prompts.entries()) {
    console.log(`\n[${index + 1}/${prompts.length}] ${prompt}`);
    const result = await runPrompt(prompt);
    results.push(result);
    if (result.ok) {
      console.log(
        `ok elapsed=${(result.elapsed_ms / 1000).toFixed(2)}s templates=${result.templates?.join(",")} missing_expected=${result.missing_expected_templates?.join(",") || "none"} coverage=${result.average_content_coverage} center=${result.average_center_content_coverage} qa_warnings=${result.warnings?.length || 0}`,
      );
      console.log(`artifact=${result.artifact_dir}`);
    } else {
      console.log(`failed elapsed=${(result.elapsed_ms / 1000).toFixed(2)}s error=${result.error}`);
    }
  }

  const summaryPath = path.join(batchDir, "batch-summary.json");
  const reportPath = path.join(batchDir, "batch-report.md");
  const montagePath = path.join(batchDir, "contact-montage.jpg");
  await createBatchMontage(results, montagePath);
  await writeFile(summaryPath, `${JSON.stringify({ prompts, results }, null, 2)}\n`, "utf8");
  await writeFile(reportPath, renderMarkdownReport(results), "utf8");

  console.log(`\nBatch summary: ${summaryPath}`);
  console.log(`Batch report: ${reportPath}`);
  if (results.some((result) => result.ok && result.contact_sheet)) console.log(`Contact montage: ${montagePath}`);
}

function getPrompts() {
  if (process.env.BATCH_PROMPTS) {
    return process.env.BATCH_PROMPTS.split("|||").map((prompt) => prompt.trim()).filter(Boolean);
  }
  return DEFAULT_PROMPTS;
}

async function runPrompt(prompt: string): Promise<BatchResult> {
  const command = await runCommand("npm", ["run", "smoke:pythagorean:spec"], {
    ...process.env,
    VIDEO_PROMPT: prompt,
  });
  const artifactDir = extractLineValue(command.stdout, "Artifacts:");
  if (command.exitCode !== 0 || !artifactDir) {
    return {
      prompt,
      ok: false,
      elapsed_ms: command.elapsedMs,
      artifact_dir: artifactDir,
      error: (command.stderr || command.stdout).slice(-2000),
    };
  }

  const metrics = await readJson(path.join(artifactDir, "metrics.json"));
  const spec = await readJson(path.join(artifactDir, "scene_spec.json"));
  const visualQa = await readJson(path.join(artifactDir, "visual_qa.json"));
  const templates = Array.isArray(spec.scenes) ? spec.scenes.map((scene: { template?: string }) => scene.template || "") : [];
  const expectedTemplates = expectedTemplatesForPrompt(prompt);
  return {
    prompt,
    ok: true,
    elapsed_ms: command.elapsedMs,
    artifact_dir: artifactDir,
    final_video: String(metrics.final_video || ""),
    contact_sheet: String(metrics.contact_sheet || ""),
    templates,
    expected_templates: expectedTemplates,
    missing_expected_templates: expectedTemplates.filter((template) => !templates.includes(template)),
    total_elapsed_ms: Number(metrics.total_elapsed_ms),
    spec_elapsed_ms: Number(metrics.spec_elapsed_ms),
    parallel_render_elapsed_ms: Number(metrics.parallel_render_elapsed_ms),
    repair_elapsed_ms: Number(metrics.repair_elapsed_ms),
    repaired_scene_ids: Array.isArray(metrics.repaired_scene_ids) ? metrics.repaired_scene_ids.map(String) : [],
    render_repair_elapsed_ms: Number(metrics.render_repair_elapsed_ms),
    render_repaired_scene_ids: Array.isArray(metrics.render_repaired_scene_ids) ? metrics.render_repaired_scene_ids.map(String) : [],
    average_content_coverage: Number(visualQa.average_content_coverage),
    average_center_content_coverage: Number(visualQa.average_center_content_coverage),
    average_main_content_coverage: Number(visualQa.average_main_content_coverage),
    edge_touch_count: Number(visualQa.edge_touch_count),
    center_edge_touch_count: Number(visualQa.center_edge_touch_count),
    sparse_frame_count: Number(visualQa.sparse_frame_count),
    tiny_frame_count: Number(visualQa.tiny_frame_count),
    warnings: Array.isArray(visualQa.warnings) ? visualQa.warnings.map(String) : [],
  };
}

async function createBatchMontage(results: BatchResult[], montagePath: string) {
  const contactSheets = results
    .filter((result) => result.ok && result.contact_sheet)
    .map((result) => result.contact_sheet as string);
  if (contactSheets.length === 0) return;
  const command = await runCommand("magick", [...contactSheets, "-append", montagePath], process.env);
  if (command.exitCode !== 0) {
    console.error(`Failed to create contact montage: ${(command.stderr || command.stdout).slice(-1000)}`);
  }
}

function expectedTemplatesForPrompt(prompt: string) {
  const text = prompt.toLowerCase();
  const expected = new Set<string>();
  if (/\bpythagorean|right triangle|hypotenuse\b/.test(text)) {
    expected.add("triangle_intro");
    expected.add("area_squares");
    expected.add("equation_summary");
  }
  if (/\bnegative|integer|fraction|decimal|number line|subtract|addition\b/.test(text)) expected.add("number_line_tracker");
  if (/\bangle|degree|ray|rotation|polygon|complementary|supplementary\b/.test(text)) expected.add("angle_geometry");
  if (/\btable|matrix|row|column|classification|organize|solids|liquids|gases\b/.test(text)) expected.add("table_matrix");
  if (/\btimeline|history|chronolog|milestone|stages over time|roadmap|evolution\b/.test(text)) expected.add("timeline");
  if (/\bbar|bars|ranking|ranked|amount|count|metric|percentage|output|more than|less than\b/.test(text)) expected.add("bar_comparison");
  if (/\blayer|level|hierarchy|earth.?s structure|atmosphere|stack|nested|composition\b/.test(text)) expected.add("layered_diagram");
  if (/\bnetwork|food web|ecosystem|dependency|dependencies|connected|components|communication|system map\b/.test(text)) expected.add("network_map");
  if (/\bsupply|demand|market|price|shortage|surplus|economics\b/.test(text)) expected.add("supply_demand_graph");
  if (/\bproof|prove|why .* true|theorem|logical|derive|derivation\b/.test(text)) expected.add("stepwise_proof");
  return [...expected];
}

function extractLineValue(output: string, label: string) {
  const line = output.split(/\r?\n/).find((item) => item.startsWith(label));
  return line?.slice(label.length).trim();
}

async function readJson(filePath: string) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

function runCommand(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<CommandResult> {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      process.stdout.write(text);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      process.stderr.write(text);
    });
    child.on("close", (exitCode) => {
      resolve({ exitCode, stdout, stderr, elapsedMs: Math.round(performance.now() - startedAt) });
    });
  });
}

function renderMarkdownReport(results: BatchResult[]) {
  const rows = results
    .map((result) =>
      [
        result.ok ? "ok" : "fail",
        result.prompt.replaceAll("|", "\\|"),
        result.templates?.join(", ") || "",
        result.expected_templates?.join(", ") || "",
        result.missing_expected_templates?.join(", ") || "",
        result.total_elapsed_ms ? `${(result.total_elapsed_ms / 1000).toFixed(2)}s` : "",
        result.spec_elapsed_ms ? `${(result.spec_elapsed_ms / 1000).toFixed(2)}s` : "",
        result.parallel_render_elapsed_ms ? `${(result.parallel_render_elapsed_ms / 1000).toFixed(2)}s` : "",
        result.repair_elapsed_ms ? `${(result.repair_elapsed_ms / 1000).toFixed(2)}s` : "",
        result.repaired_scene_ids?.join(", ") || "",
        result.render_repair_elapsed_ms ? `${(result.render_repair_elapsed_ms / 1000).toFixed(2)}s` : "",
        result.render_repaired_scene_ids?.join(", ") || "",
        result.average_content_coverage ?? "",
        result.average_center_content_coverage ?? "",
        result.average_main_content_coverage ?? "",
        result.edge_touch_count ?? "",
        result.center_edge_touch_count ?? "",
        result.sparse_frame_count ?? "",
        result.tiny_frame_count ?? "",
        result.warnings?.join("; ").replaceAll("|", "\\|") || "",
        result.artifact_dir || "",
      ].join(" | "),
    )
    .join("\n");

  return `# Structured Spec Batch Report

| Status | Prompt | Templates | Expected | Missing Expected | Total | Spec | Render | QA Repair | QA Repaired Scenes | Render Repair | Render Repaired Scenes | Coverage | Center Coverage | Main Coverage | Edge Touches | Center Edge Touches | Sparse | Tiny | Warnings | Artifact |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
${rows}
`;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
