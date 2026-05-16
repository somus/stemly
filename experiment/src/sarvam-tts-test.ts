import "dotenv/config";

import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

type SceneSpec = {
  id?: string;
  title?: string;
  narration?: string;
  duration_sec?: number;
};

type VideoSpec = {
  topic?: string;
  scenes?: SceneSpec[];
};

type CommandResult = {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  timedOut: boolean;
};

type SceneAudioMetric = {
  scene_id: string;
  text_char_count: number;
  target_duration_sec: number;
  spoken_target_duration_sec: number;
  front_pad_sec: number;
  back_pad_sec: number;
  raw_duration_sec: number | null;
  padded_duration_sec: number | null;
  raw_audio_path: string;
  padded_audio_path: string;
  request_id: string | null;
};

const ROOT = process.cwd();
const SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech";
const DEFAULT_LANGUAGE = "en-IN";
const DEFAULT_MODEL = "bulbul:v3";
const DEFAULT_SPEAKER = "shubh";
const DEFAULT_CODEC = "mp3";
const DEFAULT_SAMPLE_RATE = 24_000;
const DEFAULT_PACE = 1.05;
const DEFAULT_TEMPERATURE = 0.55;
const DEFAULT_SCENE_PAD_FRONT_SEC = 1;
const DEFAULT_SCENE_PAD_BACK_SEC = 1;
const DEFAULT_TITLE_CARD_SEC = 2;
const GEMINI_API_URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_GEMINI_MODEL = "gemini-3-flash-preview";
const SCRIPT_STARTED_AT = performance.now();

async function main() {
  const startedAt = performance.now();
  const apiKey = process.env.SARVAM_API_KEY || process.env.SARVAM_API_SUBSCRIPTION_KEY;
  const dryRun = process.env.SARVAM_TTS_DRY_RUN === "true";
  const mode = process.env.SARVAM_TTS_MODE || "scene";
  if (!apiKey && !dryRun) {
    throw new Error("SARVAM_API_KEY or SARVAM_API_SUBSCRIPTION_KEY is missing from .env");
  }

  const artifactDir = await resolveArtifactDir();
  const spec = await readVideoSpec(artifactDir);
  const language = process.env.SARVAM_TARGET_LANGUAGE_CODE || DEFAULT_LANGUAGE;
  const model = process.env.SARVAM_TTS_MODEL || DEFAULT_MODEL;
  const speaker = process.env.SARVAM_TTS_SPEAKER || DEFAULT_SPEAKER;
  const codec = process.env.SARVAM_TTS_CODEC || DEFAULT_CODEC;
  const sampleRate = Number.parseInt(process.env.SARVAM_TTS_SAMPLE_RATE || String(DEFAULT_SAMPLE_RATE), 10);
  const pace = Number.parseFloat(process.env.SARVAM_TTS_PACE || String(DEFAULT_PACE));
  const temperature = Number.parseFloat(process.env.SARVAM_TTS_TEMPERATURE || String(DEFAULT_TEMPERATURE));
  const frontPadSec = Number.parseFloat(process.env.SARVAM_SCENE_PAD_FRONT_SEC || String(DEFAULT_SCENE_PAD_FRONT_SEC));
  const backPadSec = Number.parseFloat(process.env.SARVAM_SCENE_PAD_BACK_SEC || String(DEFAULT_SCENE_PAD_BACK_SEC));
  const titleCardSec = Number.parseFloat(process.env.TITLE_CARD_SEC || String(DEFAULT_TITLE_CARD_SEC));

  await mkdir(artifactDir, { recursive: true });
  const narrationSpec =
    mode === "scene" && process.env.SARVAM_EXPAND_NARRATION !== "false"
      ? await expandSceneNarration(spec, frontPadSec, backPadSec)
      : spec;
  const text = resolveTtsText(narrationSpec);
  const manifestPath = path.join(artifactDir, "narration_manifest.json");
  await writeJson(manifestPath, buildNarrationManifest(narrationSpec, text, language, frontPadSec, backPadSec, titleCardSec));
  const srtPath = path.join(artifactDir, `subtitles.${language}.srt`);
  await writeFile(srtPath, buildSrt(narrationSpec, frontPadSec, backPadSec, titleCardSec), "utf8");

  log(`sarvam tts start artifact_dir=${artifactDir}`);
  log(
    `sarvam tts params language=${language} model=${model} speaker=${speaker} codec=${codec} sample_rate=${sampleRate} pace=${pace} mode=${mode} title_card=${titleCardSec} pad_front=${frontPadSec} pad_back=${backPadSec} dry_run=${dryRun}`,
  );
  const ttsStart = performance.now();
  const audioPath = path.join(artifactDir, `voiceover.${language}.${extensionForCodec(codec)}`);
  let requestIds: string[] = [];
  let sceneAudio: SceneAudioMetric[] = [];
  if (mode === "scene") {
    const result = await generateSceneLockedAudio({
      apiKey,
      dryRun,
      spec: narrationSpec,
      artifactDir,
      audioPath,
      language,
      model,
      speaker,
      codec,
      sampleRate,
      pace,
      temperature,
      frontPadSec,
      backPadSec,
    });
    requestIds = result.requestIds;
    sceneAudio = result.sceneAudio;
  } else if (dryRun) {
    await generateSilentAudio(audioPath, totalSpecDurationSec(spec), sampleRate);
  } else {
    const response = await callSarvamTts(apiKey as string, {
      text,
      target_language_code: language,
      model,
      speaker,
      pace,
      speech_sample_rate: sampleRate,
      output_audio_codec: codec,
      temperature,
    });
    requestIds = response.request_id ? [response.request_id] : [];
    const audioBuffer = Buffer.from(response.audios[0], "base64");
    await writeFile(audioPath, audioBuffer);
  }
  const ttsElapsedMs = elapsed(ttsStart);
  const audioStats = await stat(audioPath);
  const audioDurationSec = await maybeDuration(audioPath);

  let finalWithAudioPath: string | null = null;
  const silentVideoPath = path.join(artifactDir, "final_silent.mp4");
  if (await exists(silentVideoPath)) {
    finalWithAudioPath = path.join(artifactDir, `final_with_audio.${language}.mp4`);
    const titledVideoPath = titleCardSec > 0 ? await prependTitleCard(silentVideoPath, narrationSpec, artifactDir, titleCardSec) : silentVideoPath;
    const titledAudioPath = titleCardSec > 0 ? await prependSilence(audioPath, artifactDir, titleCardSec, sampleRate, language) : audioPath;
    await muxAudio(titledVideoPath, titledAudioPath, finalWithAudioPath);
  }

  const metrics = {
    total_elapsed_ms: elapsed(startedAt),
    tts_elapsed_ms: ttsElapsedMs,
    request_id: requestIds[0] || null,
    request_ids: requestIds,
    dry_run: dryRun,
    mode,
    title_card_sec: titleCardSec,
    front_pad_sec: frontPadSec,
    back_pad_sec: backPadSec,
    language,
    model,
    speaker,
    codec,
    sample_rate: sampleRate,
    pace,
    temperature,
    text_char_count: text.length,
    audio_size_bytes: audioStats.size,
    audio_duration_sec: audioDurationSec,
    audio_path: audioPath,
    subtitles_path: srtPath,
    narration_manifest: manifestPath,
    final_with_audio: finalWithAudioPath,
    scene_audio: sceneAudio,
  };
  await writeJson(path.join(artifactDir, `sarvam_tts_metrics.${language}.json`), metrics);

  log(`sarvam tts done elapsed_ms=${ttsElapsedMs}`);
  console.log(`Audio: ${audioPath}`);
  console.log(`Subtitles: ${srtPath}`);
  if (finalWithAudioPath) console.log(`Final with audio: ${finalWithAudioPath}`);
  console.log(`Metrics: ${path.join(artifactDir, `sarvam_tts_metrics.${language}.json`)}`);
}

async function resolveArtifactDir() {
  if (process.env.ARTIFACT_DIR) return path.resolve(ROOT, process.env.ARTIFACT_DIR);
  const entries = await readdir(path.join(ROOT, "artifacts"), { withFileTypes: true });
  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("spec-"))
      .map(async (entry) => {
        const dir = path.join(ROOT, "artifacts", entry.name);
        const sceneSpecPath = path.join(dir, "scene_spec.json");
        const stats = await stat(dir);
        return { dir, mtimeMs: stats.mtimeMs, hasSceneSpec: await exists(sceneSpecPath) };
      }),
  );
  const latest = candidates
    .filter((candidate) => candidate.hasSceneSpec)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  if (!latest) throw new Error("No artifact directory with scene_spec.json found. Set ARTIFACT_DIR explicitly.");
  return latest.dir;
}

async function readVideoSpec(artifactDir: string): Promise<VideoSpec> {
  const sceneSpecPath = path.join(artifactDir, "scene_spec.json");
  if (await exists(sceneSpecPath)) return JSON.parse(await readFile(sceneSpecPath, "utf8")) as VideoSpec;
  return { topic: "Narration", scenes: [{ narration: process.env.TTS_TEXT || "This is a short Sarvam text to speech test.", duration_sec: 30 }] };
}

function resolveTtsText(spec: VideoSpec) {
  if (process.env.TTS_TEXT) return process.env.TTS_TEXT.trim();
  const sceneText = (spec.scenes || [])
    .map((scene) => scene.narration?.trim())
    .filter((text): text is string => Boolean(text))
    .join(" ");
  if (!sceneText) throw new Error("No narration text found. Set TTS_TEXT or use an artifact with scene_spec.json.");
  if (sceneText.length > 2500) throw new Error(`Narration is too long for Sarvam REST TTS: ${sceneText.length} chars`);
  return sceneText;
}

async function callSarvamTts(apiKey: string, payload: Record<string, unknown>) {
  const response = await fetch(SARVAM_TTS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-subscription-key": apiKey,
    },
    body: JSON.stringify(payload),
  });
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(`Sarvam TTS failed: HTTP ${response.status}\n${bodyText.slice(0, 2000)}`);
  }
  const body = JSON.parse(bodyText) as { request_id?: string; audios?: string[] };
  if (!Array.isArray(body.audios) || !body.audios[0]) {
    throw new Error(`Sarvam TTS response did not include audios[0]\n${bodyText.slice(0, 2000)}`);
  }
  return { request_id: body.request_id, audios: body.audios };
}

async function expandSceneNarration(spec: VideoSpec, frontPadSec: number, backPadSec: number): Promise<VideoSpec> {
  if (!process.env.GEMINI_API_KEY) {
    log("narration expansion skipped because GEMINI_API_KEY is missing");
    return spec;
  }
  const scenes = sceneNarrations(spec);
  const prompt = `Rewrite scene narration for a short educational Manim video.

Goal:
- Keep one narration per scene.
- Each narration should sound natural at normal TTS pace.
- Each narration should take about the spoken target duration.
- Do not add extra scenes.
- Do not change scene ids.
- Keep language English.
- Return strict JSON only.

Timing:
- Scene duration includes silence padding.
- Front silence per scene: ${frontPadSec}s.
- Back silence per scene: ${backPadSec}s.
- Spoken target per scene is scene_duration - front_silence - back_silence.
- For a 10 second scene with 1s front and 1s back silence, target around 8 seconds of speech.
- Sarvam's English voice speaks this content at about 18-22 characters per second.
- For an 8 second speech window, use roughly 135-160 characters.
- Hard limit: keep every narration under 165 characters.
- Aim for about 20-26 words per 8 seconds.
- Prefer clear, compact sentences over extra detail.

Topic: ${spec.topic || "Educational explainer"}

Scenes:
${JSON.stringify(
  scenes.map((scene) => ({
    scene_id: scene.sceneId,
    duration_sec: scene.durationSec,
    spoken_target_sec: spokenTargetSec(scene.durationSec, frontPadSec, backPadSec),
    current_narration: scene.text,
  })),
  null,
  2,
)}

JSON shape:
{
  "scenes": [
    {"scene_id": "scene_001", "narration": "expanded narration"}
  ]
}`;
  const response = await callGeminiJson(prompt);
  const rewrites = new Map<string, string>();
  const responseScenes = Array.isArray((response as { scenes?: unknown[] }).scenes) ? (response as { scenes: unknown[] }).scenes : [];
  for (const item of responseScenes) {
    if (!item || typeof item !== "object") continue;
    const sceneId = String((item as { scene_id?: unknown }).scene_id || "");
    const narration = String((item as { narration?: unknown }).narration || "").trim();
    if (sceneId && narration) rewrites.set(sceneId, narration);
  }
  return {
    ...spec,
    scenes: (spec.scenes || []).map((scene, index) => {
      const sceneId = scene.id || `scene_${String(index + 1).padStart(3, "0")}`;
      return { ...scene, narration: rewrites.get(sceneId) || scene.narration };
    }),
  };
}

async function callGeminiJson(prompt: string): Promise<unknown> {
  const model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const response = await fetch(
    `${GEMINI_API_URL_BASE}/${encodeURIComponent(model)}:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          thinkingConfig: { thinkingLevel: process.env.GEMINI_THINKING_LEVEL || "low" },
        },
      }),
    },
  );
  const bodyText = await response.text();
  if (!response.ok) throw new Error(`Gemini narration rewrite failed: HTTP ${response.status}\n${bodyText.slice(0, 2000)}`);
  const body = JSON.parse(bodyText) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const content = body.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("");
  if (!content) throw new Error(`Gemini narration rewrite returned no content\n${bodyText.slice(0, 2000)}`);
  return JSON.parse(content);
}

function buildNarrationManifest(
  spec: VideoSpec,
  fullText: string,
  language: string,
  frontPadSec = 0,
  backPadSec = 0,
  titleCardSec = 0,
) {
  let cursor = titleCardSec;
  const scenes = (spec.scenes || []).map((scene, index) => {
    const durationSec = Number.isFinite(scene.duration_sec) ? Number(scene.duration_sec) : 10;
    const startSec = cursor;
    const endSec = cursor + durationSec;
    cursor = endSec;
    const speechStartSec = startSec + frontPadSec;
    const speechEndSec = Math.max(speechStartSec, endSec - backPadSec);
    return {
      scene_id: scene.id || `scene_${String(index + 1).padStart(3, "0")}`,
      title: scene.title || "",
      start_sec: startSec,
      end_sec: endSec,
      speech_start_sec: speechStartSec,
      speech_end_sec: speechEndSec,
      text: scene.narration || "",
    };
  });
  return {
    provider: "sarvam",
    language,
    title_card_sec: titleCardSec,
    front_pad_sec: frontPadSec,
    back_pad_sec: backPadSec,
    full_text: fullText,
    scenes,
  };
}

function buildSrt(spec: VideoSpec, frontPadSec = 0, backPadSec = 0, titleCardSec = 0) {
  let cursor = titleCardSec;
  const scenes = spec.scenes?.length ? spec.scenes : [{ narration: process.env.TTS_TEXT || "This is a short Sarvam text to speech test.", duration_sec: 30 }];
  return `${scenes
    .map((scene, index) => {
      const durationSec = Number.isFinite(scene.duration_sec) ? Number(scene.duration_sec) : 10;
      const startSec = cursor;
      const endSec = cursor + durationSec;
      cursor = endSec;
      const subtitleStartSec = startSec + frontPadSec;
      const subtitleEndSec = Math.max(subtitleStartSec + 0.25, endSec - backPadSec);
      return [
        String(index + 1),
        `${formatSrtTime(subtitleStartSec)} --> ${formatSrtTime(subtitleEndSec)}`,
        scene.narration || "",
      ].join("\n");
    })
    .join("\n\n")}\n`;
}

function totalSpecDurationSec(spec: VideoSpec) {
  const scenes = spec.scenes?.length ? spec.scenes : [{ duration_sec: 30 }];
  const total = scenes.reduce((sum, scene) => sum + (Number.isFinite(scene.duration_sec) ? Number(scene.duration_sec) : 10), 0);
  return total > 0 ? total : 30;
}

function sceneNarrations(spec: VideoSpec) {
  const scenes = spec.scenes?.length
    ? spec.scenes
    : [{ id: "scene_001", narration: process.env.TTS_TEXT || "This is a short Sarvam text to speech test.", duration_sec: 30 }];
  return scenes.map((scene, index) => ({
    sceneId: scene.id || `scene_${String(index + 1).padStart(3, "0")}`,
    text: scene.narration?.trim() || "",
    durationSec: Number.isFinite(scene.duration_sec) ? Number(scene.duration_sec) : 10,
  }));
}

function spokenTargetSec(durationSec: number, frontPadSec: number, backPadSec: number) {
  return Math.max(0.5, durationSec - frontPadSec - backPadSec);
}

async function generateSceneLockedAudio(options: {
  apiKey: string | undefined;
  dryRun: boolean;
  spec: VideoSpec;
  artifactDir: string;
  audioPath: string;
  language: string;
  model: string;
  speaker: string;
  codec: string;
  sampleRate: number;
  pace: number;
  temperature: number;
  frontPadSec: number;
  backPadSec: number;
}) {
  const sceneDir = path.join(options.artifactDir, "sarvam_scene_audio", options.language);
  await mkdir(sceneDir, { recursive: true });

  const requestIds: string[] = [];
  const sceneAudio: SceneAudioMetric[] = [];
  for (const scene of sceneNarrations(options.spec)) {
    if (!scene.text) throw new Error(`No narration text for ${scene.sceneId}`);
    const targetSpeechSec = spokenTargetSec(scene.durationSec, options.frontPadSec, options.backPadSec);
    const rawAudioPath = path.join(sceneDir, `${scene.sceneId}.raw.${extensionForCodec(options.codec)}`);
    const paddedAudioPath = path.join(sceneDir, `${scene.sceneId}.padded.${extensionForCodec(options.codec)}`);

    log(`scene tts start ${scene.sceneId} scene_sec=${scene.durationSec} speech_target_sec=${targetSpeechSec}`);
    if (options.dryRun) {
      await generateSilentAudio(rawAudioPath, Math.min(scene.durationSec, 1), options.sampleRate);
    } else {
      const response = await callSarvamTts(options.apiKey as string, {
        text: scene.text,
        target_language_code: options.language,
        model: options.model,
        speaker: options.speaker,
        pace: options.pace,
        speech_sample_rate: options.sampleRate,
        output_audio_codec: options.codec,
        temperature: options.temperature,
      });
      if (response.request_id) requestIds.push(response.request_id);
      const audioBuffer = Buffer.from(response.audios[0], "base64");
      await writeFile(rawAudioPath, audioBuffer);
    }

    const rawDurationSec = await maybeDuration(rawAudioPath);
    await fitAudioToScene(rawAudioPath, paddedAudioPath, scene.durationSec, options.frontPadSec, options.backPadSec);
    const paddedDurationSec = await maybeDuration(paddedAudioPath);
    sceneAudio.push({
      scene_id: scene.sceneId,
      text_char_count: scene.text.length,
      target_duration_sec: scene.durationSec,
      spoken_target_duration_sec: targetSpeechSec,
      front_pad_sec: options.frontPadSec,
      back_pad_sec: options.backPadSec,
      raw_duration_sec: rawDurationSec,
      padded_duration_sec: paddedDurationSec,
      raw_audio_path: rawAudioPath,
      padded_audio_path: paddedAudioPath,
      request_id: requestIds[requestIds.length - 1] || null,
    });
    log(`scene tts done ${scene.sceneId} raw_sec=${rawDurationSec} padded_sec=${paddedDurationSec}`);
  }

  await concatAudio(sceneAudio.map((scene) => scene.padded_audio_path), options.audioPath, options.artifactDir);
  return { requestIds, sceneAudio };
}

async function prependSilence(audioPath: string, artifactDir: string, durationSec: number, sampleRate: number, language: string) {
  const silencePath = path.join(artifactDir, `title_silence.${language}.mp3`);
  const outputPath = path.join(artifactDir, `voiceover_with_title.${language}.mp3`);
  await generateSilentAudio(silencePath, durationSec, sampleRate);
  await concatAudio([silencePath, audioPath], outputPath, artifactDir, "sarvam_title_audio_concat.txt");
  return outputPath;
}

async function generateSilentAudio(audioPath: string, durationSec: number, sampleRate: number) {
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `anullsrc=r=${sampleRate}:cl=mono`,
      "-t",
      durationSec.toFixed(3),
      audioPath,
    ],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Dry-run audio generation failed\n${result.stderr || result.stdout}`);
  }
}

async function fitAudioToScene(inputPath: string, outputPath: string, durationSec: number, frontPadSec: number, backPadSec: number) {
  const speechEndSec = Math.max(frontPadSec, durationSec - backPadSec);
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputPath,
      "-af",
      `adelay=${Math.round(frontPadSec * 1000)}:all=1,apad=pad_dur=${durationSec.toFixed(3)},atrim=0:${durationSec.toFixed(3)},asetpts=N/SR/TB`,
      "-t",
      durationSec.toFixed(3),
      outputPath,
    ],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Scene audio padding failed\n${result.stderr || result.stdout}`);
  }
  const rawDurationSec = await maybeDuration(inputPath);
  if (rawDurationSec !== null && rawDurationSec > speechEndSec - frontPadSec + 0.25) {
    log(`warning scene speech longer than target raw_sec=${rawDurationSec} target_sec=${speechEndSec - frontPadSec}`);
  }
}

async function concatAudio(inputPaths: string[], outputPath: string, artifactDir: string, listFileName = "sarvam_audio_concat.txt") {
  const listPath = path.join(artifactDir, listFileName);
  await writeFile(listPath, inputPaths.map((inputPath) => `file '${inputPath.replaceAll("'", "'\\''")}'`).join("\n") + "\n", "utf8");
  const result = await runCommand(
    "ffmpeg",
    ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", outputPath],
    { cwd: ROOT, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Scene audio concat failed\n${result.stderr || result.stdout}`);
  }
}

async function muxAudio(videoPath: string, audioPath: string, outputPath: string) {
  const videoDuration = await maybeDuration(videoPath);
  const args = [
    "-y",
    "-i",
    videoPath,
    "-i",
    audioPath,
    "-filter_complex",
    `[1:a]apad=pad_dur=${Math.max(0, videoDuration || 30).toFixed(3)}[a]`,
    "-map",
    "0:v:0",
    "-map",
    "[a]",
    "-t",
    String(Math.max(0, videoDuration || 30).toFixed(3)),
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    outputPath,
  ];
  const result = await runCommand("ffmpeg", args, { cwd: ROOT, timeoutMs: 60_000 });
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`FFmpeg audio mux failed\n${result.stderr || result.stdout}`);
  }
}

async function prependTitleCard(videoPath: string, spec: VideoSpec, artifactDir: string, durationSec: number) {
  const titleVideoPath = path.join(artifactDir, "title_card.mp4");
  const outputPath = path.join(artifactDir, "final_silent_with_title.mp4");
  const title = compactTitle(spec.topic || spec.scenes?.[0]?.title || "Educational Explainer");
  await renderManimTitleCard(title, titleVideoPath, artifactDir, durationSec);

  const normalizedVideoPath = path.join(artifactDir, "final_silent.normalized_for_title.mp4");
  await normalizeVideoForConcat(videoPath, normalizedVideoPath);
  await concatVideos([titleVideoPath, normalizedVideoPath], outputPath, artifactDir);
  return outputPath;
}

async function renderManimTitleCard(title: string, outputPath: string, artifactDir: string, durationSec: number) {
  const sourcePath = path.join(artifactDir, "title_card.py");
  const mediaDir = path.join(artifactDir, "title_card_media");
  await mkdir(mediaDir, { recursive: true });
  await writeFile(
    sourcePath,
    `from manim import *\n\nconfig.frame_rate = 15\nconfig.pixel_width = 854\nconfig.pixel_height = 480\nconfig.background_color = \"#0f172a\"\n\nclass TitleCard(Scene):\n    def construct(self):\n        title = Text(${pyString(title)}, font_size=44, color=\"#f8fafc\")\n        if title.width > 10.0:\n            title.scale_to_fit_width(10.0)\n        title.move_to(ORIGIN)\n        self.add(title)\n        self.wait(${durationSec.toFixed(3)})\n`,
    "utf8",
  );
  const result = await runCommand(
    "uv",
    ["run", "manim", "-ql", sourcePath, "TitleCard", "--media_dir", mediaDir],
    { cwd: ROOT, timeoutMs: 60_000 },
  );
  await writeFile(path.join(artifactDir, "title_card.render.log"), `$ ${result.command}\n\n[stdout]\n${result.stdout}\n\n[stderr]\n${result.stderr}`, "utf8");
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Title card Manim render failed\n${result.stderr || result.stdout}`);
  }
  const rendered = await findFirstMp4(mediaDir);
  if (!rendered) throw new Error("Title card Manim render did not produce an mp4");
  await copyFile(rendered, outputPath);
}

function pyString(value: string) {
  return JSON.stringify(value);
}

async function normalizeVideoForConcat(inputPath: string, outputPath: string) {
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputPath,
      "-vf",
      "scale=854:480,fps=15,format=yuv420p",
      "-an",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      outputPath,
    ],
    { cwd: ROOT, timeoutMs: 60_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Video normalization for title concat failed\n${result.stderr || result.stdout}`);
  }
}

async function concatVideos(inputPaths: string[], outputPath: string, artifactDir: string) {
  const inputs = inputPaths.flatMap((inputPath) => ["-i", inputPath]);
  const resetFilters = inputPaths.map((_, index) => `[${index}:v]setpts=PTS-STARTPTS,fps=15,format=yuv420p[v${index}]`).join(";");
  const concatInputs = inputPaths.map((_, index) => `[v${index}]`).join("");
  const result = await runCommand(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      `${resetFilters};${concatInputs}concat=n=${inputPaths.length}:v=1:a=0[v]`,
      "-map",
      "[v]",
      "-r",
      "15",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      outputPath,
    ],
    { cwd: ROOT, timeoutMs: 60_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`Title video concat failed\n${result.stderr || result.stdout}`);
  }
}

function compactTitle(value: string) {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > 72 ? `${compact.slice(0, 69)}...` : compact;
}

async function maybeDuration(filePath: string) {
  const result = await runCommand(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    { cwd: ROOT, timeoutMs: 15_000 },
  );
  if (result.exitCode !== 0 || result.timedOut) return null;
  const value = Number.parseFloat(result.stdout.trim());
  return Number.isFinite(value) ? Number(value.toFixed(3)) : null;
}

async function findFirstMp4(dir: string): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findFirstMp4(entryPath);
      if (nested) return nested;
    } else if (entry.isFile() && entry.name.endsWith(".mp4")) {
      return entryPath;
    }
  }
  return null;
}

function runCommand(command: string, args: string[], options: { cwd: string; timeoutMs: number }): Promise<CommandResult> {
  const startedAt = performance.now();
  const commandText = [command, ...args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))].join(" ");
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      resolve({ command: commandText, exitCode, stdout, stderr, elapsedMs: elapsed(startedAt), timedOut });
    });
  });
}

function formatSrtTime(seconds: number) {
  const millis = Math.round(seconds * 1000);
  const hh = Math.floor(millis / 3_600_000);
  const mm = Math.floor((millis % 3_600_000) / 60_000);
  const ss = Math.floor((millis % 60_000) / 1000);
  const ms = millis % 1000;
  return `${pad(hh, 2)}:${pad(mm, 2)}:${pad(ss, 2)},${pad(ms, 3)}`;
}

function pad(value: number, width: number) {
  return String(value).padStart(width, "0");
}

function extensionForCodec(codec: string) {
  const normalized = codec.toLowerCase();
  if (normalized === "linear16") return "pcm";
  if (normalized === "mulaw") return "ulaw";
  if (normalized === "alaw") return "alaw";
  return normalized;
}

async function exists(filePath: string) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writeJson(filePath: string, value: unknown) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function elapsed(startedAt: number) {
  return Math.round(performance.now() - startedAt);
}

function log(message: string) {
  const sinceStart = ((performance.now() - SCRIPT_STARTED_AT) / 1000).toFixed(2);
  console.log(`[sarvam-tts ${sinceStart}s] ${message}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
