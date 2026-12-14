import { useState, useEffect } from "react";
import type { AgentRole, Provider, ServerConfig, RepoFileInfo } from "../types";
import { ROLE_COLORS, ROLE_ORDER, PROVIDER_MODELS } from "../types";
import type { SessionConfig } from "../App";

interface Props {
  serverConfig: ServerConfig | null;
  onStart: (cfg: SessionConfig) => void;
}

const DEFAULT_MODELS: Record<AgentRole, { provider: Provider; modelId: string }> = {
  researcher:  { provider: "openrouter", modelId: "thinkingmachines/inkling-small:free" },
  steelman:    { provider: "openrouter", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free" },
  adversary:   { provider: "openrouter", modelId: "nex-agi/nex-n2.5-pro:free" },
  expert:      { provider: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
  synthesizer: { provider: "openrouter", modelId: "inclusionai/ling-3.0-flash-vl:free" },
  judge:       { provider: "openrouter", modelId: "thinkingmachines/inkling:free" },
};

const PRESETS = [
  { emoji: "💻", label: "Code",     text: "Build a complete TypeScript REST API with JWT authentication, role-based access control, PostgreSQL integration, and comprehensive error handling" },
  { emoji: "🔬", label: "Research", text: "Deep research on the current state of nuclear fusion energy — timeline, major players, technical barriers, and realistic commercial outlook for 2025-2030" },
  { emoji: "📊", label: "Analysis", text: "Compare PostgreSQL vs MongoDB vs DynamoDB for a high-traffic real-time gaming backend — benchmarks, trade-offs, and a final recommendation" },
  { emoji: "📝", label: "Strategy", text: "Create a comprehensive go-to-market strategy for a B2B SaaS product targeting mid-size logistics companies" },
];

type ModelPack = "fast" | "deep" | "mixed";

const PACKS: Record<ModelPack, { label: string; desc: string; models: (avail: Provider[]) => Record<AgentRole, { provider: Provider; modelId: string }> }> = {
  fast: {
    label: "⚡ Fast",
    desc: "OpenRouter Free: Nex-N2.5-Mini/Pro + Ling Flash — fastest free reasoning models",
    models: () => ({
      researcher:  { provider: "openrouter", modelId: "nex-agi/nex-n2.5-mini:free" },
      steelman:    { provider: "openrouter", modelId: "inclusionai/ling-3.0-flash-vl:free" },
      adversary:   { provider: "openrouter", modelId: "nex-agi/nex-n2.5-mini:free" },
      expert:      { provider: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
      synthesizer: { provider: "openrouter", modelId: "inclusionai/ling-3.0-flash-vl:free" },
      judge:       { provider: "openrouter", modelId: "nex-agi/nex-n2.5-pro:free" },
    }),
  },
  deep: {
    label: "🧠 Deep",
    desc: "OpenRouter Free: Inkling + Nemotron Ultra + Nex-Pro — strongest free reasoning models",
    models: () => ({
      researcher:  { provider: "openrouter", modelId: "thinkingmachines/inkling-small:free" },
      steelman:    { provider: "openrouter", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free" },
      adversary:   { provider: "openrouter", modelId: "nex-agi/nex-n2.5-pro:free" },
      expert:      { provider: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
      synthesizer: { provider: "openrouter", modelId: "inclusionai/ling-3.0-flash-vl:free" },
      judge:       { provider: "openrouter", modelId: "thinkingmachines/inkling:free" },
    }),
  },
  mixed: {
    label: "🌐 Multi-Model",
    desc: "OpenRouter Free: Six distinct free reasoning models — maximum diversity",
    models: () => ({
      researcher:  { provider: "openrouter", modelId: "thinkingmachines/inkling-small:free" },
      steelman:    { provider: "openrouter", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free" },
      adversary:   { provider: "openrouter", modelId: "nex-agi/nex-n2.5-pro:free" },
      expert:      { provider: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
      synthesizer: { provider: "openrouter", modelId: "inclusionai/ling-3.0-flash-vl:free" },
      judge:       { provider: "openrouter", modelId: "thinkingmachines/inkling:free" },
    }),
  },
};

const DOMAINS = ["Software Engineering", "Law", "Medicine", "Finance", "Science", "Marketing", "Security", "Data Science"];

export default function ThinkTankInput({ serverConfig, onStart }: Props) {
  const [input, setInput]               = useState("");
  const [maxRounds, setMaxRounds]       = useState(3);
  const [threshold, setThreshold]       = useState(88);
  const [customContext, setCustomCtx]   = useState("");
  const [expertDomain, setExpertDomain] = useState("");
  const [showAdvanced, setShowAdv]      = useState(false);
  const [activePack, setActivePack]     = useState<ModelPack | null>(null);
  const [agentModels, setAgentModels]   = useState<Record<AgentRole, { provider: Provider; modelId: string }>>(DEFAULT_MODELS);

  // Repository import state
  const [repoUrl, setRepoUrl]           = useState("");
  const [repoToken, setRepoToken]       = useState("");
  const [repoFiles, setRepoFiles]       = useState<RepoFileInfo[] | null>(null);
  const [repoFilter, setRepoFilter]     = useState("");
  const [repoImporting, setRepoImporting] = useState(false);
  const [repoError, setRepoError]       = useState("");
  const [enableSteelman, setSteelman]   = useState(true);

  // Document upload / URL state
  const [docTab, setDocTab]             = useState<"file" | "url">("file");
  const [docId, setDocId]               = useState<string | null>(null);
  const [docMeta, setDocMeta]           = useState<{ label: string; chars: number } | null>(null);
  const [docImporting, setDocImporting] = useState(false);
  const [docError, setDocError]         = useState("");
  const [docUrlInput, setDocUrlInput]   = useState("");
  const [isDragOver, setIsDragOver]     = useState(false);

  const available = serverConfig?.availableProviders ?? ["gemini"];
  const freeOnly = serverConfig?.freeOnly === true;
  const adaptive = serverConfig?.adaptiveCouncil === true;
  const effectiveModels = freeOnly ? serverConfig.defaultModels : agentModels;

  // Start with the models configured by the server.
  useEffect(() => {
    if (serverConfig) {
      setAgentModels(serverConfig.defaultModels);
      setActivePack(null);
    }
  }, [serverConfig]);

  const applyPack = (pack: ModelPack) => {
    setActivePack(pack);
    setAgentModels(PACKS[pack].models(available));
  };

  const handleAgentModel = (role: AgentRole, field: "provider" | "modelId", val: string) => {
    setActivePack("fast"); // custom
    if (field === "provider") {
      const first = PROVIDER_MODELS[val as Provider]?.[0];
      if (!first) return;
      setAgentModels((p) => ({ ...p, [role]: { provider: val as Provider, modelId: first.modelId } }));
    } else {
      setAgentModels((p) => ({ ...p, [role]: { ...p[role], modelId: val } }));
    }
  };

  const handleImportRepo = async () => {
    if (!repoUrl.trim()) return;
    setRepoImporting(true);
    setRepoError("");
    setRepoFiles(null);
    try {
      const res = await fetch("/api/repo/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoUrl: repoUrl.trim(), token: repoToken || undefined }),
      });
      const data = await res.json() as { files?: RepoFileInfo[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Import failed");
      setRepoFiles(data.files ?? []);
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setRepoImporting(false);
    }
  };

  const handleClearRepo = () => {
    setRepoUrl("");
    setRepoToken("");
    setRepoFiles(null);
    setRepoError("");
    setCustomCtx("");
  };

  const DOC_DEFAULT_TASK = "Review and improve this document to the highest possible quality — make it the absolute best version possible.";

  const applyDocResult = (id: string, label: string, chars: number) => {
    setDocId(id);
    setDocMeta({ label, chars });
    setDocError("");
    if (!input.trim()) setInput(DOC_DEFAULT_TASK);
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setDocImporting(true);
    setDocError("");
    setDocId(null);
    setDocMeta(null);
    const form = new FormData();
    for (const f of Array.from(files)) form.append("files", f);
    try {
      const res = await fetch("/api/documents/upload", { method: "POST", body: form });
      const data = await res.json() as { docId?: string; files?: {name:string}[]; totalChars?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      const names = (data.files ?? []).map((f: {name:string}) => f.name).join(", ");
      applyDocResult(data.docId!, names, data.totalChars!);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setDocImporting(false);
    }
  };

  const handleFetchUrl = async () => {
    if (!docUrlInput.trim()) return;
    setDocImporting(true);
    setDocError("");
    setDocId(null);
    setDocMeta(null);
    try {
      const res = await fetch("/api/documents/fetch-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: docUrlInput.trim() }),
      });
      const data = await res.json() as { docId?: string; title?: string; url?: string; totalChars?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Fetch failed");
      const label = data.title || new URL(data.url!).hostname;
      applyDocResult(data.docId!, label, data.totalChars!);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : "Fetch failed");
    } finally {
      setDocImporting(false);
    }
  };

  const handleClearDoc = () => {
    setDocId(null);
    setDocMeta(null);
    setDocError("");
    setDocUrlInput("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    onStart({
      input: input.trim(),
      maxRounds,
      qualityThreshold: threshold,
      customContext,
      expertDomain,
      agentModels: effectiveModels,
      enableSteelman,
      ...(adaptive ? { council: "adaptive" as const } : {}),
      ...(docId ? { docId } : {}),
      ...(repoUrl.trim() ? { repoUrl: repoUrl.trim(), ...(repoToken.trim() ? { repoToken: repoToken.trim() } : {}) } : {}),
    });
  };

  const agentMeta = serverConfig?.agentMeta;

  return (
    <div className="think-tank-input">
      {/* Hero */}
      <section className="hero-section" aria-labelledby="hero-heading">
        <div className="hero-copy">
          <span className="hero-eyebrow"><span className="hero-eyebrow-dot" /> A WORKSPACE FOR BETTER THINKING</span>
          <h1 className="hero-title" id="hero-heading">Think further.<br /><span>Decide better.</span></h1>
          <p className="hero-sub">
            Give Think Tank a question, draft, or codebase. A council of specialists weighs the evidence, challenges each other’s reasoning, and explains where they agree or disagree.
          </p>
          <a className="hero-cta" href="#task-input" onClick={(event) => { event.preventDefault(); document.getElementById("task-input")?.focus(); }}>Start a new session <span aria-hidden="true">↗</span></a>
        </div>
        <div className="hero-process" aria-label="How Think Tank works">
          <div className="hero-process-head"><span>THE THINK TANK METHOD</span><span className="process-live"><span /> LIVE ROUNDS</span></div>
          <div className="process-step"><span className="process-number">01</span><div><strong>Explore</strong><p>Assemble specialists for the question and gather evidence.</p></div></div>
          <div className="process-step"><span className="process-number">02</span><div><strong>Challenge</strong><p>Put competing recommendations and their evidence to the test.</p></div></div>
          <div className="process-step"><span className="process-number">03</span><div><strong>Refine</strong><p>Deliver a clearer answer with the full debate attached.</p></div></div>
        </div>
      </section>

      <section className="feature-grid" aria-label="What you can do">
        <a className="feature-card" href="#task-input"><span className="feature-icon">✳</span><strong>Ask anything</strong><span>Research, analysis, strategy, and code.</span><span className="feature-arrow" aria-hidden="true">↗</span></a>
        <a className="feature-card" href="#document-context"><span className="feature-icon">▤</span><strong>Bring your sources</strong><span>Use a document or article as context.</span><span className="feature-arrow" aria-hidden="true">↗</span></a>
        <a className="feature-card" href="#repo-context"><span className="feature-icon">⌘</span><strong>Work on a repo</strong><span>Import code and review proposed changes.</span><span className="feature-arrow" aria-hidden="true">↗</span></a>
      </section>

      {/* Main input */}
      <div className="input-card">
        <form onSubmit={handleSubmit}>
          <div className="input-card-heading"><div><span className="section-eyebrow">NEW SESSION</span><h2>What are we working on?</h2><p>Start with a clear goal. Add sources and tune the process below.</p></div><span className="input-card-symbol" aria-hidden="true">✳</span></div>
          <label className="input-label" htmlFor="task-input">Your task or question</label>
          <textarea
            id="task-input"
            className="main-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Describe what the Think Tank should work on in detail. The more specific, the better the output..."
            rows={5}
          />

          {/* Preset chips */}
          <div className="presets-label">Try an example</div>
          <div className="presets-row">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="preset-chip"
                onClick={() => setInput(p.text)}
              >
                {p.emoji} {p.label}
              </button>
            ))}
          </div>

          {/* Steelman toggle */}
          <div className={`steelman-toggle-row ${enableSteelman ? "enabled" : ""}`}>
            <button
              type="button"
              onClick={() => setSteelman(!enableSteelman)}
              style={{
                position: "relative", width: 44, height: 24, borderRadius: 12, border: "none", cursor: "pointer",
                background: enableSteelman ? "var(--blue)" : "#bac7d2", transition: "background 0.2s", flexShrink: 0,
              }}
              aria-label="Include the Steelman"
              aria-pressed={enableSteelman}
            >
              <span style={{
                position: "absolute", top: 3, left: enableSteelman ? 23 : 3,
                width: 18, height: 18, borderRadius: "50%", background: "#fff",
                transition: "left 0.2s", boxShadow: "0 1px 3px rgba(0,0,0,0.3)"
              }} />
            </button>
            <div>
              <div style={{ fontSize: ".85rem", fontWeight: 600, color: enableSteelman ? "var(--blue)" : "var(--text2)" }}>
                🛡️ Steelman Agent {enableSteelman ? "— ON" : "— OFF"}
              </div>
              <div style={{ fontSize: ".75rem", color: "var(--text3)", marginTop: 1 }}>
                {enableSteelman
                  ? "Builds the strongest case FOR your idea before the Adversary attacks — deeper, fairer debate"
                  : "Skip the Steelman — Adversary attacks directly without a prior defense"}
              </div>
            </div>
          </div>

          {/* Controls */}
          <div className="controls-row">
            <div className="control-block">
              <div className="control-label">Rounds: {maxRounds}</div>
              <input
                type="range"
                className="control-slider"
                min={1} max={6} value={maxRounds}
                onChange={(e) => setMaxRounds(Number(e.target.value))}
              />
              <div className="control-hint">Each round runs all 5 agents. More = deeper refinement.</div>
            </div>

            <div className="control-block">
              <div className="control-label">Quality threshold</div>
              <div className="threshold-pills">
                {([80, 88, 92, 95] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`threshold-pill ${threshold === t ? "active" : ""}`}
                    onClick={() => setThreshold(t)}
                  >{t}</button>
                ))}
              </div>
              <div className="control-hint">Judge approves when score reaches this number.</div>
            </div>
          </div>

          {/* Repository import */}
          <div className="repo-section" id="repo-context">
            <div className="repo-section-header">
              <span className="repo-section-title">📁 Import GitHub Repository</span>
              <span className="repo-section-sub">Feed the codebase to all agents — results can be pushed back as a PR</span>
            </div>

            {repoFiles ? (
              <div className="repo-imported">
                <div className="repo-imported-info">
                  <span className="repo-imported-icon">✅</span>
                  <div>
                    <div className="repo-imported-name">{repoUrl}</div>
                    <div className="repo-imported-count">{repoFiles.length} files imported · {Math.round(repoFiles.reduce((s, f) => s + f.size, 0) / 1024)}KB of context</div>
                  </div>
                </div>
                <button type="button" className="btn btn-ghost" style={{ fontSize: ".78rem", padding: "4px 10px" }} onClick={handleClearRepo}>
                  Clear
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="repo-input-row">
                  <input
                    type="text"
                    className="repo-url-input"
                    placeholder="https://github.com/owner/repo"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleImportRepo())}
                  />
                  {!serverConfig?.githubConfigured && (
                    <input
                      type="password"
                      className="repo-token-input"
                      placeholder="Token (private repos)"
                      value={repoToken}
                      onChange={(e) => setRepoToken(e.target.value)}
                    />
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost repo-import-btn"
                    disabled={!repoUrl.trim() || repoImporting}
                    onClick={handleImportRepo}
                  >
                    {repoImporting ? "Importing..." : "Import"}
                  </button>
                </div>

                {repoImporting && (
                  <div className="repo-loading-indicator" style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "rgba(99,102,241,0.08)", borderRadius: 6, border: "1px solid rgba(99,102,241,0.2)" }}>
                    <span className="spinner-dot" style={{ width: 8, height: 8, borderRadius: "50%", background: "#6366f1", animation: "pulse 1.2s infinite" }} />
                    <span style={{ fontSize: ".78rem", color: "var(--text2)" }}>
                      Downloading repository archive & extracting file tree...
                    </span>
                  </div>
                )}
              </div>
            )}

            {repoError && <div className="repo-error">{repoError}</div>}

            {repoFiles && repoFiles.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {/* Search filter for imported files */}
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input
                    type="text"
                    className="repo-url-input"
                    placeholder="Filter imported files (e.g. .ts, src/)..."
                    value={repoFilter}
                    onChange={(e) => setRepoFilter(e.target.value)}
                    style={{ fontSize: ".76rem", padding: "4px 10px", width: "100%", maxWidth: 320 }}
                  />
                  {repoFilter && (
                    <span style={{ fontSize: ".75rem", color: "var(--text3)" }}>
                      {repoFiles.filter(f => f.path.toLowerCase().includes(repoFilter.toLowerCase().trim())).length} matched
                    </span>
                  )}
                </div>

                <div className="repo-file-list">
                  {repoFilter.trim() ? (
                    // Filtered results
                    <>
                      {repoFiles
                        .filter(f => f.path.toLowerCase().includes(repoFilter.toLowerCase().trim()))
                        .slice(0, 50)
                        .map((f) => (
                          <span key={f.path} className="repo-file-chip highlight">{f.path}</span>
                        ))}
                    </>
                  ) : repoFiles.length <= 30 ? (
                    // Small repos: show all file chips
                    <>
                      {repoFiles.map((f) => (
                        <span key={f.path} className="repo-file-chip">{f.path}</span>
                      ))}
                    </>
                  ) : (
                    // Large repos: show directory summary with top-level counts
                    <>
                      {(() => {
                        const dirs = new Map<string, number>();
                        let rootCount = 0;
                        for (const f of repoFiles) {
                          if (f.path.includes("/")) {
                            const topDir = f.path.split("/")[0]!;
                            dirs.set(topDir, (dirs.get(topDir) ?? 0) + 1);
                          } else {
                            rootCount++;
                          }
                        }
                        const sorted = [...dirs.entries()].sort((a, b) => b[1] - a[1]);
                        return (
                          <>
                            {rootCount > 0 && (
                              <span className="repo-file-chip" style={{ fontWeight: 600 }}>(root) × {rootCount}</span>
                            )}
                            {sorted.slice(0, 15).map(([dir, count]) => (
                              <span key={dir} className="repo-file-chip">
                                📁 {dir}/ <span style={{ opacity: 0.6, marginLeft: 4 }}>×{count}</span>
                              </span>
                            ))}
                            {sorted.length > 15 && (
                              <span className="repo-file-chip" style={{ opacity: .6 }}>+{sorted.length - 15} more dirs</span>
                            )}
                          </>
                        );
                      })()}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Document upload / URL section */}
          <div className="repo-section" id="document-context">
            <div className="repo-section-header">
              <span className="repo-section-title">📄 Improve a Document or Article</span>
              <span className="repo-section-sub">Upload a file or paste a URL — agents will debate and refine it</span>
            </div>

            {/* Tab toggle */}
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              {(["file", "url"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => { setDocTab(tab); handleClearDoc(); }}
                  style={{
                    padding: "5px 14px", borderRadius: 8, fontSize: ".8rem", fontWeight: 600, cursor: "pointer",
                    border: docTab === tab ? "1px solid var(--blue)" : "1px solid var(--border)",
                    background: docTab === tab ? "rgba(38,98,123,0.1)" : "transparent",
                    color: docTab === tab ? "var(--blue)" : "var(--text3)",
                  }}
                >
                  {tab === "file" ? "📄 Upload File" : "🔗 Paste URL"}
                </button>
              ))}
            </div>

            {docMeta ? (
              <div className="repo-imported">
                <div className="repo-imported-info">
                  <span className="repo-imported-icon">✅</span>
                  <div>
                    <div className="repo-imported-name">{docMeta.label}</div>
                    <div className="repo-imported-count">~{docMeta.chars.toLocaleString()} chars loaded</div>
                  </div>
                </div>
                <button type="button" className="btn btn-ghost" style={{ fontSize: ".78rem", padding: "4px 10px" }} onClick={handleClearDoc}>
                  Clear
                </button>
              </div>
            ) : docTab === "file" ? (
              <div
                className={`repo-input-row`}
                style={{
                  flexDirection: "column", gap: 0,
                  border: isDragOver ? "2px dashed var(--blue)" : "2px dashed var(--border2)",
                  borderRadius: 10, padding: "20px 16px", textAlign: "center", transition: "border 0.2s",
                  background: isDragOver ? "rgba(59,130,246,0.06)" : "transparent", cursor: "pointer",
                }}
                onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setIsDragOver(false); handleUploadFiles(e.dataTransfer.files); }}
                onClick={() => document.getElementById("doc-file-input")?.click()}
              >
                <input
                  id="doc-file-input"
                  type="file"
                  multiple
                  accept=".pdf,.docx,.txt,.md,.html,.htm"
                  style={{ display: "none" }}
                  onChange={(e) => e.target.files && handleUploadFiles(e.target.files)}
                />
                {docImporting ? (
                  <div style={{ color: "var(--text3)", fontSize: ".85rem" }}>Parsing document...</div>
                ) : (
                  <>
                    <div style={{ fontSize: "1.5rem", marginBottom: 6 }}>📂</div>
                    <div style={{ fontSize: ".85rem", color: "var(--text2)", fontWeight: 600 }}>
                      Drop files here or click to browse
                    </div>
                    <div style={{ fontSize: ".75rem", color: "var(--text3)", marginTop: 4 }}>
                      PDF, DOCX, TXT, MD, HTML — up to 5 files, 10MB each
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="repo-input-row">
                <input
                  type="url"
                  className="repo-url-input"
                  placeholder="https://example.com/article"
                  value={docUrlInput}
                  onChange={(e) => setDocUrlInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleFetchUrl())}
                />
                <button
                  type="button"
                  className="btn btn-ghost repo-import-btn"
                  disabled={!docUrlInput.trim() || docImporting}
                  onClick={handleFetchUrl}
                >
                  {docImporting ? "Fetching..." : "Fetch"}
                </button>
              </div>
            )}

            {docError && <div className="repo-error">{docError}</div>}
          </div>

          {/* Advanced toggle */}
          {adaptive && <p className="control-hint">Each session seats three task-specific specialists. You’ll see the roster when the debate starts.</p>}
          {freeOnly && <p className="control-hint">Free-only deployment. {serverConfig.freeCouncilModels?.length
            ? `The council uses ${serverConfig.freeCouncilModels.length} allowed OpenRouter models. Each turn shows the model that answered.`
            : `All agents use ${serverConfig.defaultModels.researcher.modelId}. Model selection is locked.`}</p>}
          <button
            type="button"
            className={`advanced-toggle ${showAdvanced ? "open" : ""}`}
            aria-expanded={showAdvanced}
            onClick={() => setShowAdv(!showAdvanced)}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
              <path d="M4 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
            </svg>
            Advanced configuration
            {showAdvanced ? "" : " — model packs, context, domain expert"}
          </button>

          {showAdvanced && (
            <div className="advanced-panel">
              {/* Model packs */}
              {!freeOnly && available.includes("openrouter") && <div>
                <div className="control-label" style={{ marginBottom: 10 }}>Model packs</div>
                <div className="preset-packs">
                  {(Object.entries(PACKS) as [ModelPack, typeof PACKS[ModelPack]][]).map(([key, pack]) => (
                    <button
                      key={key}
                      type="button"
                      className={`preset-pack ${activePack === key ? "active" : ""}`}
                      onClick={() => applyPack(key)}
                    >
                      <span className="preset-pack-name">{pack.label}</span>
                      <span className="preset-pack-desc">{pack.desc}</span>
                    </button>
                  ))}
                </div>
              </div>}

              {/* Per-agent config */}
              {(!freeOnly || !adaptive) && <div>
                <div className="control-label" style={{ marginBottom: 10 }}>Per-agent models</div>
                <div className="agent-config-grid">
                  {agentMeta && ROLE_ORDER.map((role) => {
                    const meta = agentMeta[role];
                    const current = effectiveModels[role];
                    if (!meta || !current) return null;
                    return (
                      <div key={role} className="agent-cfg-card" style={{ borderLeftColor: ROLE_COLORS[role] }}>
                        <div className="agent-cfg-header" style={{ color: ROLE_COLORS[role] }}>
                          <span>{meta.emoji}</span>
                          <span>{meta.name}</span>
                        </div>
                        <div className="agent-cfg-desc">{meta.description}</div>
                        <select
                          className="agent-cfg-select"
                          value={current.provider}
                          disabled={freeOnly}
                          onChange={(e) => handleAgentModel(role, "provider", e.target.value)}
                        >
                          {available.map((p) => <option key={p} value={p}>{p}</option>)}
                        </select>
                        <select
                          className="agent-cfg-select"
                          value={current.modelId}
                          disabled={freeOnly}
                          onChange={(e) => handleAgentModel(role, "modelId", e.target.value)}
                        >
                          {(freeOnly ? [{ modelId: current.modelId, label: current.modelId }] : PROVIDER_MODELS[current.provider])?.map((m) => (
                            <option key={m.modelId} value={m.modelId}>{m.label}</option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>}

              {/* Domain expert pin */}
              <div>
                <div className="control-label" style={{ marginBottom: 8 }}>🎓 Pin Expert Domain</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                  {DOMAINS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      className={`preset-chip ${expertDomain === d ? "active" : ""}`}
                      style={expertDomain === d ? { borderColor: "var(--purple)", color: "var(--purple)", background: "rgba(188,140,255,.08)" } : {}}
                      onClick={() => setExpertDomain(expertDomain === d ? "" : d)}
                    >
                      {d}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  className="domain-input"
                  placeholder="Or type a custom domain..."
                  value={expertDomain}
                  onChange={(e) => setExpertDomain(e.target.value)}
                />
              </div>

              {/* Custom context */}
              <div>
                <div className="control-label" style={{ marginBottom: 8 }}>Additional context for all agents</div>
                <textarea
                  className="context-textarea"
                  placeholder="E.g., 'This is for a fintech startup targeting SMBs. We use React + Node.js + PostgreSQL. Budget is constrained.'"
                  value={customContext}
                  onChange={(e) => setCustomCtx(e.target.value)}
                  rows={3}
                />
              </div>

              {/* Features */}
              {serverConfig && (
                <div>
                  <div className="control-label" style={{ marginBottom: 8 }}>Features</div>
                  <div className="feature-toggles">
                    <div className={`feature-toggle ${serverConfig.tavilyEnabled ? "enabled" : ""}`}>
                      <div className="feature-toggle-dot" />
                      🔍 Web Search {serverConfig.tavilyEnabled ? "enabled" : "(add TAVILY_API_KEY to enable)"}
                    </div>
                    <div className="feature-toggle enabled">
                      <div className="feature-toggle-dot" />
                      ⚡ Live streaming
                    </div>
                    <div className="feature-toggle enabled">
                      <div className="feature-toggle-dot" />
                      🧠 Reasoning traces (R1/o1)
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <button type="submit" className="btn-launch" disabled={!input.trim()}>
            ⚡ Launch Think Tank — {maxRounds} round{maxRounds !== 1 ? "s" : ""}, {threshold}+ quality
          </button>
        </form>
      </div>
    </div>
  );
}
