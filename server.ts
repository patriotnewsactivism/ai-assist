import "dotenv/config";

import express from "express";
import { EventEmitter } from "events";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import multer from "multer";
import {
  routeInput,
  runRoundtable,
  DEFAULT_AGENT_MODELS,
  FALLBACK_AGENT_MODELS,
  getAvailableProviders,
  isTavilyEnabled,
  isGitHubConfigured,
  AGENT_META,
  fetchRepoFiles,
  buildRepoContext,
  createPullRequest,
  parseFilesFromOutput,
  extractPdf,
  extractDocx,
  extractHtml,
  fetchUrl,
  buildMarkdownReport,
  buildJsonExport,
  buildPdfReport,
  extractChanges,
} from "./engine/index.js";
import type { ThinkTankConfig, SSEEventPayload, AgentRole, Provider } from "./engine/index.js";
import { authRouter, loadAuthConfig, requireAuth } from "./security/auth.js";
import { effectiveModel, isFreeOnly } from "./engine/modelPolicy.js";
import { ConcurrencyGate, SlidingWindowLimiter, clientIp, loadLimits, principalOrIp, rateLimit } from "./security/rateLimit.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Validate at startup — fail fast with a clear message rather than a cryptic auth error on first request
const GEMINI_KEY    = (process.env["GEMINI_API_KEY"]   || "").trim();
const ANTHROPIC_KEY = (process.env["ANTHROPIC_API_KEY"] || "").trim();
const DEEPSEEK_KEY  = (process.env["DEEPSEEK_API_KEY"]  || "").trim();
const OPENAI_KEY    = (process.env["OPENAI_API_KEY"]    || "").trim();
const GROQ_KEY      = (process.env["GROQ_API_KEY"]      || "").trim();
const OPENROUTER_KEY = (process.env["OPENROUTER_API_KEY"] || "").trim();
if (!GEMINI_KEY && !ANTHROPIC_KEY && !DEEPSEEK_KEY && !OPENAI_KEY && !GROQ_KEY && !OPENROUTER_KEY) {
  console.error("[Server] FATAL: No API keys configured. Set at least OPENROUTER_API_KEY, GEMINI_API_KEY or DEEPSEEK_API_KEY.");
  process.exit(1);
}

const app = express();
const PORT = process.env["PORT"] || 5000;

// ── Security: auth + rate limiting ──────────────────────────────────────────
// Everything under /api is authenticated and rate limited BEFORE the 50 MB body parsers
// below, so unauthenticated or throttled callers never cost us a parse. Static assets stay
// public (the SPA must load to show its login screen). Fails closed at boot if misconfigured.
let AUTH: ReturnType<typeof loadAuthConfig>;
let LIMITS: ReturnType<typeof loadLimits>;
try {
  AUTH = loadAuthConfig();
  LIMITS = loadLimits();
} catch (err) {
  console.error(`[Server] FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
if (AUTH.disabled) console.warn("[Server] WARNING: THINKTANK_AUTH=disabled — all /api routes are unauthenticated (dev only)");

// Railway terminates TLS at one proxy hop; without this every client shares the proxy's IP.
app.set("trust proxy", 1);

const TEN_MIN = 10 * 60_000;
const preAuthLimiter  = new SlidingWindowLimiter({ windowMs: TEN_MIN, max: LIMITS.preAuthPer10Min });
const generalLimiter  = new SlidingWindowLimiter({ windowMs: TEN_MIN, max: LIMITS.generalPer10Min });
const heavyLimiter    = new SlidingWindowLimiter({ windowMs: TEN_MIN, max: LIMITS.heavyPer10Min });
const ttsLimiter      = new SlidingWindowLimiter({ windowMs: TEN_MIN, max: LIMITS.ttsPer10Min });
const debateLimiter   = new SlidingWindowLimiter({ windowMs: 60 * 60_000, max: LIMITS.debatePerHour });
const loginFailures   = new SlidingWindowLimiter({ windowMs: 15 * 60_000, max: LIMITS.loginFailures });
const debateGate      = new ConcurrencyGate(LIMITS.maxConcurrentDebates);

// Unauthenticated liveness probe (Railway healthcheck). Reveals nothing about configuration.
app.get("/api/healthz", (_req, res) => { res.json({ ok: true }); });

app.use("/api", rateLimit(preAuthLimiter, (req) => `ip:${clientIp(req)}`));
app.use("/api/auth", authRouter(AUTH, loginFailures));
app.use("/api", requireAuth(AUTH));
app.use("/api", rateLimit(generalLimiter, principalOrIp));
app.use("/api/repo", rateLimit(heavyLimiter, principalOrIp));
app.use("/api/documents", rateLimit(heavyLimiter, principalOrIp));
app.use("/api/tts", rateLimit(ttsLimiter, principalOrIp));
app.post("/api/debate", rateLimit(debateLimiter, principalOrIp));

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));
app.use(express.static(path.join(__dirname, "dist")));

// Per-session event emitters for SSE
const sessionEmitters = new Map<string, EventEmitter>();
const sessionResults  = new Map<string, { finalOutput: string; error?: string }>();

// In-memory document store — keyed by docId, cleaned up after use
const uploadedDocs = new Map<string, string>();

// --- Run persistence (survives process restarts, powers history/export) ---
const RUNS_DIR = path.join(__dirname, "runs");
try { fs.mkdirSync(RUNS_DIR, { recursive: true }); } catch { /* already exists */ }

interface PersistedRun {
  sessionId: string;
  input: string;
  mode?: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "complete" | "error";
  events: SSEEventPayload[];
  finalOutput: string;
  error?: string;
  repoUrl?: string;
  repoFiles?: Array<{ path: string; content: string }>;
}

function runFilePath(sessionId: string) {
  return path.join(RUNS_DIR, `${sessionId}.json`);
}

function saveRun(run: PersistedRun) {
  try {
    fs.writeFileSync(runFilePath(run.sessionId), JSON.stringify(run));
  } catch (err) {
    console.warn("[Runs] Failed to persist run", run.sessionId, err);
  }
}

function loadRun(sessionId: string): PersistedRun | null {
  try {
    const raw = fs.readFileSync(runFilePath(sessionId), "utf8");
    return JSON.parse(raw) as PersistedRun;
  } catch {
    return null;
  }
}

function listRuns(): Array<{ sessionId: string; input: string; mode?: string; status: string; startedAt: string; finishedAt?: string }> {
  try {
    const files = fs.readdirSync(RUNS_DIR).filter((f) => f.endsWith(".json"));
    const runs = files.map((f) => {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, f), "utf8")) as PersistedRun;
        return {
          sessionId: run.sessionId,
          input: run.input.slice(0, 200),
          status: run.status,
          startedAt: run.startedAt,
          ...(run.mode !== undefined ? { mode: run.mode } : {}),
          ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
        };
      } catch {
        return null;
      }
    }).filter((r): r is NonNullable<typeof r> => r !== null);
    runs.sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || ""));
    return runs;
  } catch {
    return [];
  }
}

// Multer — memory storage, 10MB limit per file, max 5 files
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// GET /api/config
app.get("/api/config", (_req, res) => {
  res.json({
    availableProviders: getAvailableProviders(),
    tavilyEnabled: isTavilyEnabled(),
    githubConfigured: isGitHubConfigured(),
    ttsEnabled: !isFreeOnly() && !!(process.env["DEEPGRAM_API_KEY"] || "").trim(),
    agentMeta: AGENT_META,
    freeOnly: isFreeOnly(),
    defaultModels: Object.fromEntries(Object.entries(DEFAULT_AGENT_MODELS).map(([role, model]) => [role, effectiveModel(model)])),
  });
});

// POST /api/repo/import
app.post("/api/repo/import", async (req, res) => {
  const { repoUrl, token } = req.body as { repoUrl: string; token?: string };
  if (!repoUrl) return res.status(400).json({ error: "repoUrl is required" });
  const effectiveToken = token || (process.env["GITHUB_TOKEN"] ?? "").trim() || undefined;
  try {
    const files = await fetchRepoFiles(repoUrl, effectiveToken);
    res.json({ files: files.map((f) => ({ path: f.path, size: f.content.length })) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Import failed" });
  }
});

// POST /api/repo/push
app.post("/api/repo/push", async (req, res) => {
  const { repoUrl, finalOutput, prTitle, prBody: customPrBody, selectedFiles, token } = req.body as {
    repoUrl: string;
    finalOutput: string;
    prTitle?: string;
    prBody?: string;
    selectedFiles?: string[];
    token?: string;
  };
  if (!repoUrl || !finalOutput) return res.status(400).json({ error: "repoUrl and finalOutput are required" });
  const effectiveToken = token || (process.env["GITHUB_TOKEN"] ?? "").trim();
  if (!effectiveToken) return res.status(400).json({ error: "GitHub token required" });
  let files = parseFilesFromOutput(finalOutput);
  if (files.length === 0) return res.status(400).json({ error: "No files detected in the output." });

  if (Array.isArray(selectedFiles) && selectedFiles.length > 0) {
    const selectedSet = new Set(selectedFiles);
    files = files.filter((f) => selectedSet.has(f.path));
    if (files.length === 0) return res.status(400).json({ error: "None of the selected files were found in the output." });
  }

  try {
    const defaultBody = `## AI Think Tank Output\n\nThis PR was generated automatically by the AI Think Tank.\n\n**Files changed:** ${files.length}\n\n${files.map((f) => `- \`${f.path}\``).join("\n")}`;
    const prBody = customPrBody?.trim() ? customPrBody.trim() : defaultBody;
    const prUrl = await createPullRequest(repoUrl, files, prTitle || "Think Tank: AI-generated changes", prBody, effectiveToken);
    res.json({ prUrl, filesCommitted: files.length });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Push failed" });
  }
});

// POST /api/documents/upload — parse uploaded files and store extracted text
app.post("/api/documents/upload", (req, res, next) => {
  upload.array("files", 5)(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message ?? "File upload failed" });
    next();
  });
}, async (req, res) => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files || files.length === 0) return res.status(400).json({ error: "No files provided" });

  const MAX_TOTAL = 200_000;
  const parts: string[] = [];
  const meta: { name: string; size: number }[] = [];

  for (const file of files) {
    const ext = path.extname(file.originalname).toLowerCase();
    let text = "";
    try {
      if (ext === ".pdf") {
        text = await extractPdf(file.buffer);
      } else if (ext === ".docx") {
        text = await extractDocx(file.buffer);
      } else if (ext === ".html" || ext === ".htm") {
        text = extractHtml(file.buffer.toString("utf8"));
      } else {
        // .txt, .md, and anything else — plain text
        text = file.buffer.toString("utf8");
      }
    } catch (err) {
      return res.status(422).json({ error: `Could not parse ${file.originalname}: ${err instanceof Error ? err.message : err}` });
    }
    parts.push(`### ${file.originalname}\n\n${text}`);
    meta.push({ name: file.originalname, size: file.size });
  }

  let combined = parts.join("\n\n---\n\n");
  if (combined.length > MAX_TOTAL) {
    combined = combined.slice(0, MAX_TOTAL) + "\n\n[...truncated]";
  }

  const docId = `doc_${Date.now()}`;
  uploadedDocs.set(docId, combined);

  // Auto-clean after 30 minutes in case the session never starts
  setTimeout(() => uploadedDocs.delete(docId), 30 * 60 * 1000);

  res.json({ docId, files: meta, totalChars: combined.length });
});

// POST /api/documents/fetch-url — fetch and extract a URL
app.post("/api/documents/fetch-url", async (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url?.trim()) return res.status(400).json({ error: "url is required" });

  try {
    const { text, title, contentType } = await fetchUrl(url.trim());
    const docId = `doc_${Date.now()}`;
    uploadedDocs.set(docId, text);
    setTimeout(() => uploadedDocs.delete(docId), 30 * 60 * 1000);
    res.json({ docId, title, url: url.trim(), contentType, totalChars: text.length });
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : "Failed to fetch URL" });
  }
});

// POST /api/debate — start a think tank session
app.post("/api/debate", (req, res) => {
  const {
    input, maxRounds = 3, agentModels, customContext,
    qualityThreshold, expertDomain, repoUrl, repoToken,
    enableSteelman, docId, mode,
  } = req.body as {
    input: string;
    maxRounds?: number;
    agentModels?: Record<AgentRole, { provider: Provider; modelId: string }>;
    customContext?: string;
    qualityThreshold?: number;
    expertDomain?: string;
    repoUrl?: string;
    repoToken?: string;
    enableSteelman?: boolean;
    docId?: string;
    mode?: "debate" | "article_polish";
  };

  if (!input?.trim()) return res.status(400).json({ error: "Input is required" });

  // Server-wide cap on simultaneous debates: each one fans out to several paid LLM calls.
  const releaseSlot = debateGate.tryAcquire();
  if (!releaseSlot) {
    res.setHeader("Retry-After", "30");
    return res.status(429).json({ error: "Too many debates running; try again shortly", retryAfterSec: 30 });
  }

  const sessionId = Date.now().toString();
  const emitter = new EventEmitter();
  emitter.setMaxListeners(20);
  sessionEmitters.set(sessionId, emitter);

  const run: PersistedRun = {
    sessionId,
    input: input.trim(),
    mode: mode || "debate",
    startedAt: new Date().toISOString(),
    status: "running",
    events: [],
    finalOutput: "",
  };
  saveRun(run);

  const emitAndPersist = (event: SSEEventPayload) => {
    emitter.emit("event", event);
    run.events.push(event);
    saveRun(run);
  };

  (async () => {
    try {
      let fullContext = customContext || "";

      // Prepend uploaded document / URL content
      if (docId) {
        const docText = uploadedDocs.get(docId);
        if (docText) {
          const docBlock = mode === "article_polish"
            ? `SOURCE DOCUMENT — REFERENCE ONLY. This is the underlying record (e.g. a court order, official ruling, or filing). Do NOT rewrite, paraphrase, alter, or reformat any part of this source document. Use it strictly as ground truth to fact-check and inform your edits to the ARTICLE DRAFT found in the main input below.\n\n${docText}\n\n=== END SOURCE DOCUMENT — everything above this line must be left untouched ===`
            : `DOCUMENT TO IMPROVE:\n\n${docText}`;
          fullContext = fullContext ? `${docBlock}\n\n${fullContext}` : docBlock;
          uploadedDocs.delete(docId); // one-time use
        }
      }

      if (mode === "article_polish") {
        fullContext = `${fullContext ? fullContext + "\n\n" : ""}TASK: The main input is a news/investigative article DRAFT written by the author. Your job is only to refine, tighten, and polish that draft — improve clarity, flow, and precision, and flag or fix any factual claim that conflicts with the SOURCE DOCUMENT above. Never output, rewrite, or replace the source document itself. Never invent facts not supported by the source or the draft. Return only the improved article text.`;
      }

      // Append repo context
      if (repoUrl) {
        const token = repoToken || (process.env["GITHUB_TOKEN"] ?? "").trim() || undefined;
        const files = await fetchRepoFiles(repoUrl, token);
        const repoCtx = buildRepoContext(files);
        fullContext = fullContext ? `${fullContext}\n\n${repoCtx}` : repoCtx;
        run.repoUrl = repoUrl;
        run.repoFiles = files.map((f) => ({ path: f.path, content: f.content }));
        saveRun(run);
      }

      const config: ThinkTankConfig = {
        input: input.trim(),
        maxRounds: Math.min(Math.max(1, maxRounds), 8),
        agentModels: agentModels ?? (
          (process.env["ANTHROPIC_API_KEY"] || "").trim()
            ? DEFAULT_AGENT_MODELS
            : FALLBACK_AGENT_MODELS
        ),
        ...(fullContext ? { customContext: fullContext } : {}),
        ...(qualityThreshold !== undefined ? { qualityThreshold } : {}),
        ...(expertDomain ? { expertDomain } : {}),
        ...(enableSteelman !== undefined ? { enableSteelman } : {}),
      };

      const routing = await routeInput(config.input);
      emitAndPersist({ type: "routing", data: routing } satisfies SSEEventPayload);

      const finalOutput = await runRoundtable(config, routing, (event) => {
        emitAndPersist(event);
      });

      sessionResults.set(sessionId, { finalOutput });
      run.status = "complete";
      run.finalOutput = finalOutput;
      run.finishedAt = new Date().toISOString();
      saveRun(run);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      emitAndPersist({ type: "error", data: { message } } satisfies SSEEventPayload);
      sessionResults.set(sessionId, { finalOutput: "", error: message });
      run.status = "error";
      run.error = message;
      run.finishedAt = new Date().toISOString();
      saveRun(run);
    } finally {
      releaseSlot();
      emitter.emit("done");
      setTimeout(() => {
        sessionEmitters.delete(sessionId);
        sessionResults.delete(sessionId);
      }, 120_000);
    }
  })();

  res.json({ sessionId });
});

// GET /api/debate/runs — list all persisted runs (newest first), for history/review
app.get("/api/debate/runs", (_req, res) => {
  res.json({ runs: listRuns() });
});

// GET /api/debate/runs/:id — full raw run (events + final output) for review/export
app.get("/api/debate/runs/:id", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  res.json(run);
});

// DELETE /api/debate/runs/:id — delete a persisted run
app.delete("/api/debate/runs/:id", (req, res) => {
  const filePath = runFilePath(req.params.id);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      return res.json({ success: true, deleted: req.params.id });
    } catch (err) {
      return res.status(500).json({ error: "Failed to delete run" });
    }
  }
  res.status(404).json({ error: "Run not found" });
});

// GET /api/debate/runs/:id/export — plain-text download of the final output (legacy)
app.get("/api/debate/runs/:id/export", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="thinktank-run-${run.sessionId}.txt"`);
  res.send(run.finalOutput || "[run did not complete]");
});

// GET /api/debate/runs/:id/export/pdf — full PDF report download
app.get("/api/debate/runs/:id/export/pdf", async (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  try {
    const pdfBuffer = await buildPdfReport(run);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="thinktank-report-${run.sessionId}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[Export] PDF generation failed:", err);
    res.status(500).json({ error: "PDF generation failed" });
  }
});

// GET /api/debate/runs/:id/export/markdown — full markdown report
app.get("/api/debate/runs/:id/export/markdown", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  const md = buildMarkdownReport(run, { fullHistory: true });
  res.setHeader("Content-Type", "text/markdown; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="thinktank-report-${run.sessionId}.md"`);
  res.send(md);
});

// GET /api/debate/runs/:id/export/final — just the final output, no history
app.get("/api/debate/runs/:id/export/final", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="thinktank-final-${run.sessionId}.txt"`);
  res.send(run.finalOutput || "[run did not complete]");
});

// GET /api/debate/runs/:id/export/json — full structured JSON
app.get("/api/debate/runs/:id/export/json", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  const json = buildJsonExport(run);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="thinktank-session-${run.sessionId}.json"`);
  res.send(json);
});

// GET /api/debate/runs/:id/export/changes — file change manifest (for repo sessions)
app.get("/api/debate/runs/:id/export/changes", (req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  const changes = extractChanges(run.finalOutput, run.repoFiles);
  res.json({ changes, sessionId: run.sessionId, repoUrl: run.repoUrl });
});

// GET /api/debate/stream/:sessionId — SSE stream
app.get("/api/debate/stream/:sessionId", (req, res) => {
  const { sessionId } = req.params;
  const emitter = sessionEmitters.get(sessionId);

  // No live emitter in THIS process — either the run already finished, or the
  // server process restarted mid-run (deploy, crash, Railway respin). Either
  // way, the persisted run on disk is the source of truth: replay whatever
  // happened, and resolve to a real terminal state instead of a bare 404 so a
  // reconnecting client always gets a coherent answer.
  if (!emitter) {
    const result = sessionResults.get(sessionId);
    const persisted = loadRun(sessionId);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");

    if (result) {
      res.write(`data: ${JSON.stringify({ type: "complete", data: { finalOutput: result.finalOutput, totalRounds: 0 } })}\n\n`);
      res.end();
      return;
    }

    if (persisted) {
      // Replay every event that was captured before the disconnect/restart
      for (const ev of persisted.events) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
      if (persisted.status === "complete") {
        res.write(`data: ${JSON.stringify({ type: "complete", data: { finalOutput: persisted.finalOutput, totalRounds: 0 } })}\n\n`);
      } else if (persisted.status === "error") {
        res.write(`data: ${JSON.stringify({ type: "error", data: { message: persisted.error || "Run failed" } })}\n\n`);
      } else {
        // Was still "running" on disk with no live emitter — the process died
        // mid-run. Surface the partial progress plus a clear, honest message
        // rather than pretending it's still in flight.
        res.write(`data: ${JSON.stringify({ type: "error", data: { message: "Server restarted before this run finished. Partial progress above is saved and exportable from Run History." } })}\n\n`);
      }
      res.end();
      return;
    }

    res.status(404).json({ error: "Session not found" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const onEvent = (event: SSEEventPayload) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const onDone  = () => { res.end(); cleanup(); };

  // Heartbeat every 15s — keeps Railway/proxies from dropping idle SSE connections
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);

  const cleanup = () => {
    clearInterval(heartbeat);
    emitter.off("event", onEvent);
    emitter.off("done", onDone);
  };

  emitter.on("event", onEvent);
  emitter.once("done", onDone);
  req.on("close", cleanup);
});

// Distinct Deepgram Aura-2 voice per agent role so the debate sounds like different speakers
const AGENT_VOICE_IDS: Record<string, string> = {
  researcher:  "aura-2-hermes-en",  // masculine — expressive, engaging, informative
  steelman:    "aura-2-atlas-en",   // masculine — enthusiastic, confident storyteller
  adversary:   "aura-2-mars-en",    // masculine — smooth but pointed, god-of-war theming
  expert:      "aura-2-jupiter-en", // masculine — deep, knowledgeable, baritone
  synthesizer: "aura-2-athena-en",  // feminine — calm, smooth, professional educator
  judge:       "aura-2-zeus-en",    // masculine — deep, trustworthy, authoritative
};

// POST /api/tts — text -> mp3 audio via Deepgram Aura-2, voice chosen by agent role.
// Keeps the Deepgram key server-side; the client only ever sends role+text.
// Switched from ElevenLabs 2026-07-14: ElevenLabs free-tier character quota
// (10k/month) was exhausted mid-debate, and 401s from quota exhaustion look
// identical to auth failures, silently dropping clips with no clear signal.
// Deepgram Aura-2 has no low free-tier character ceiling like that for our
// volume and we already hold a working DEEPGRAM_API_KEY (used for CaseBuddy
// transcription), so no new secret was needed.
app.post("/api/tts", async (req, res) => {
  if (isFreeOnly()) return res.status(403).json({ error: "THINKTANK_FREE_ONLY forbids speech-provider inference" });
  const { text, role } = req.body as { text?: string; role?: string };
  const apiKey = (process.env["DEEPGRAM_API_KEY"] || "").trim();
  if (!apiKey) return res.status(400).json({ error: "Deepgram not configured" });
  if (!text) return res.status(400).json({ error: "text is required" });

  const voiceModel = AGENT_VOICE_IDS[role || ""] || AGENT_VOICE_IDS["synthesizer"];
  // Keep clips snappy for a live back-and-forth debate rather than reading a full essay.
  // Deepgram Aura-2 hard-rejects any request over 2000 chars with a 413 -- verified via
  // live curl binary search 2026-07-14 (1999 chars = 200 OK, 2001 chars = 413). 2500 was
  // a leftover from the old ElevenLabs limit and was silently dropping every long clip.
  const clipped = text.slice(0, 1900);

  try {
    const dgResp = await fetch(
      `https://api.deepgram.com/v1/speak?model=${voiceModel}&encoding=mp3`,
      {
        method: "POST",
        headers: {
          "Authorization": `Token ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: clipped }),
      }
    );
    if (!dgResp.ok) {
      const errBody = await dgResp.text();
      console.warn(`[TTS] Deepgram error ${dgResp.status}: ${errBody.slice(0, 200)}`);
      return res.status(dgResp.status).json({ error: "TTS provider error" });
    }
    res.setHeader("Content-Type", "audio/mpeg");
    const buf = Buffer.from(await dgResp.arrayBuffer());
    res.send(buf);
  } catch (err) {
    console.error("[TTS] request failed", err);
    res.status(500).json({ error: "TTS request failed" });
  }
});

// Fallback: serve React app
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "dist", "index.html"));
});

app.listen(PORT, () => {
  console.log(`\n🚀 AI Think Tank running at http://localhost:${PORT}`);
  console.log(`📡 Providers: ${getAvailableProviders().join(", ") || "none"}`);
  console.log(`🔍 Web search: ${isTavilyEnabled() ? "enabled (Tavily)" : "disabled"}`);
});
