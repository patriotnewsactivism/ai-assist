import { useState, useEffect, useRef } from "react";
import ThinkTankInput from "./components/ThinkTankInput";
import LiveDebate from "./components/LiveDebate";
import FinalResult from "./components/FinalResult";
import HistoryDrawer, { reconstructStateFromRun } from "./components/HistoryDrawer";
import "./App.css";
import "./light-theme.css";
import type {
  AgentRole,
  AgentTurn,
  CouncilMember,
  Provider,
  RouterOutput,
  RoundResult,
  SandboxResultEvent,
  ServerConfig,
  SSEEventPayload,
  PersistedRunDetail,
} from "./types";

export interface ThinkingAgent {
  memberId?: string;
  role: AgentRole;
  name: string;
  emoji: string;
  round: number;
}

export interface AppState {
  status: "idle" | "running" | "complete" | "error";
  sessionId?: string | undefined;
  routing: RouterOutput | null;
  council?: CouncilMember[];
  assemblingCouncil?: boolean;
  rounds: RoundResult[];
  turns: AgentTurn[];
  sandboxResults: SandboxResultEvent[];
  thinking: ThinkingAgent | null;
  finalOutput: string;
  totalRounds: number;
  enableSteelman: boolean;
  repoUrl?: string | undefined;
  error?: string | undefined;
}

export interface SessionConfig {
  input: string;
  maxRounds: number;
  qualityThreshold: number;
  customContext: string;
  expertDomain: string;
  agentModels: Record<AgentRole, { provider: Provider; modelId: string }>;
  enableSteelman?: boolean;
  council?: "adaptive";
  repoUrl?: string;
  repoToken?: string;
  docId?: string;
}

const EMPTY_STATE: AppState = {
  status: "idle",
  routing: null,
  rounds: [],
  turns: [],
  sandboxResults: [],
  thinking: null,
  finalOutput: "",
  totalRounds: 0,
  enableSteelman: true,
};

// One TTS clip at a time, in strict order
interface TtsItem {
  role: string;
  text: string;
}

export default function App() {
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [configFailed, setConfigFailed] = useState(false);
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [voiceOn, setVoiceOn] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [savedRunCount, setSavedRunCount] = useState<number>(0);
  const [resumableSession, setResumableSession] = useState<{ id: string; prompt: string } | null>(null);

  const ttsQueueRef = useRef<TtsItem[]>([]);
  const ttsPlayingRef = useRef(false);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const stopStreamRef = useRef<(() => void) | null>(null);

  const refreshRunCount = () => {
    fetch("/api/debate/runs")
      .then((r) => r.json())
      .then((data: { runs: Array<{ sessionId: string; input: string }> }) => {
        setSavedRunCount(data.runs?.length || 0);
        const lastId = localStorage.getItem("thinktank_active_session");
        if (lastId) {
          const match = data.runs?.find((r) => r.sessionId === lastId);
          if (match) {
            setResumableSession({ id: match.sessionId, prompt: match.input });
          }
        }
      })
      .catch(() => {});
  };

  const loadServerConfig = () => {
    setConfigFailed(false);
    fetch("/api/config")
      .then((response) => {
        if (!response.ok) throw new Error("Could not load configuration");
        return response.json() as Promise<ServerConfig>;
      })
      .then(setServerConfig)
      .catch(() => setConfigFailed(true));
  };

  useEffect(() => {
    loadServerConfig();
    refreshRunCount();
    return () => stopStreamRef.current?.();
  }, []);

  const processTtsQueue = () => {
    if (ttsPlayingRef.current) return;
    const next = ttsQueueRef.current.shift();
    if (!next) return;
    ttsPlayingRef.current = true;

    fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: next.text, role: next.role }),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`TTS ${r.status}`);
        return r.blob();
      })
      .then((blob) => {
        currentAudioRef.current?.pause();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        currentAudioRef.current = audio;
        const advance = () => {
          URL.revokeObjectURL(url);
          ttsPlayingRef.current = false;
          currentAudioRef.current = null;
          processTtsQueue();
        };
        audio.onended = advance;
        audio.onerror = advance;
        audio.play().catch(advance);
      })
      .catch((err) => {
        console.warn("[TTS] failed, skipping clip:", err);
        ttsPlayingRef.current = false;
        processTtsQueue();
      });
  };

  const enqueueTts = (role: string, text: string) => {
    if (!voiceOn || !serverConfig?.ttsEnabled) return;
    const clean = text.replace(/```[\s\S]*?```/g, " code omitted. ").trim();
    if (!clean) return;
    ttsQueueRef.current.push({ role, text: clean });
    processTtsQueue();
  };

  const stopVoice = () => {
    ttsQueueRef.current = [];
    ttsPlayingRef.current = false;
    currentAudioRef.current?.pause();
    currentAudioRef.current = null;
  };

  const connectToStream = (sessionId: string, after = 0) => {
    stopStreamRef.current?.();
    let retryCount = 0;
    let source: EventSource;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      source.close();
      clearTimeout(timer);
    };
    stopStreamRef.current = stop;

    const connect = () => {
      source = new EventSource(`/api/debate/stream/${sessionId}?after=${after}`);
      source.onmessage = (message) => {
        if (stopStreamRef.current !== stop) return;
        retryCount = 0;
        if (message.lastEventId) after = Number(message.lastEventId);
        const event = JSON.parse(message.data) as SSEEventPayload;
        if (event.type === "agent_complete") enqueueTts(event.data.role, event.data.output);
        if (event.type === "complete" || event.type === "error") {
          stop();
          refreshRunCount();
        }
        setState((previous) => {
          const current = { ...previous, error: undefined };
          switch (event.type) {
            case "routing":
              return { ...current, routing: event.data };
            case "council":
              return { ...current, council: event.data.members, assemblingCouncil: false };
            case "agent_thinking":
              return { ...current, thinking: event.data };
            case "agent_complete":
              return { ...current, thinking: null, turns: [...current.turns, event.data] };
            case "sandbox_result":
              return { ...current, sandboxResults: [...current.sandboxResults, event.data] };
            case "round_complete":
              return { ...current, rounds: [...current.rounds, event.data] };
            case "complete":
              return { ...current, status: "complete", thinking: null, finalOutput: event.data.finalOutput, totalRounds: event.data.totalRounds };
            case "error":
              return { ...current, status: "error", thinking: null, error: event.data.message };
            default:
              return current;
          }
        });
      };

      source.onerror = () => {
        source.close();
        if (stopStreamRef.current !== stop) return;
        if (retryCount >= 6) {
          setState((state) => state.status === "running" ? { ...state, status: "error", error: "Connection lost. Open Run History to check for saved progress." } : state);
          return;
        }
        retryCount += 1;
        const delayMs = Math.min(1000 * 2 ** (retryCount - 1), 10_000);
        setState((state) => state.status === "running" ? { ...state, error: `Connection lost. Reconnecting (${retryCount}/6)…` } : state);
        timer = setTimeout(connect, delayMs);
      };
    };

    connect();
  };

  const handleStart = async (cfg: SessionConfig) => {
    stopStreamRef.current?.();
    stopStreamRef.current = null;
    stopVoice();
    setResumableSession(null);
    setState({ ...EMPTY_STATE, status: "running", assemblingCouncil: cfg.council === "adaptive", enableSteelman: cfg.enableSteelman ?? true, ...(cfg.repoUrl ? { repoUrl: cfg.repoUrl } : {}) });

    let sessionId: string;
    try {
      const res = await fetch("/api/debate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: cfg.input,
          maxRounds: cfg.maxRounds,
          agentModels: cfg.agentModels,
          customContext: cfg.customContext || undefined,
          qualityThreshold: cfg.qualityThreshold,
          expertDomain: cfg.expertDomain || undefined,
          enableSteelman: cfg.enableSteelman,
          council: cfg.council,
          repoUrl: cfg.repoUrl || undefined,
          repoToken: cfg.repoToken || undefined,
          docId: cfg.docId || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || `Could not start the session (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as { sessionId: string };
      sessionId = data.sessionId;
      localStorage.setItem("thinktank_active_session", sessionId);
      setState((s) => ({ ...s, sessionId }));
      refreshRunCount();
    } catch (err) {
      setState((s) => ({
        ...s,
        status: "error",
        error: err instanceof Error ? err.message : "Failed to start session",
      }));
      return;
    }

    connectToStream(sessionId);
  };

  const openSavedRun = (detail: PersistedRunDetail) => {
    stopStreamRef.current?.();
    stopStreamRef.current = null;
    stopVoice();
    setState(reconstructStateFromRun(detail));
    setResumableSession(null);
    if (detail.status === "running") connectToStream(detail.sessionId, detail.events.length);
  };

  const handleResumeSavedSession = async (sessionId: string) => {
    try {
      const res = await fetch(`/api/debate/runs/${sessionId}`);
      if (!res.ok) throw new Error("Could not load session");
      openSavedRun(await res.json() as PersistedRunDetail);
    } catch (err) {
      alert("Failed to restore session");
      localStorage.removeItem("thinktank_active_session");
      setResumableSession(null);
    }
  };

  const handleReset = () => {
    stopStreamRef.current?.();
    stopStreamRef.current = null;
    stopVoice();
    localStorage.removeItem("thinktank_active_session");
    setResumableSession(null);
    setState(EMPTY_STATE);
  };

  const hasPartialProgress = state.turns.length > 0 || state.rounds.length > 0;

  return (
    <div className="app">
      <header className="app-header">
        <button className="header-logo" onClick={handleReset} type="button" aria-label="Think Tank home">
          <img className="header-logo-icon" src="/thinktank-mark.svg" alt="" />
          <span className="header-logo-text">Think Tank</span>
        </button>
        <div className="header-actions">
          {serverConfig?.tavilyEnabled && (
            <span className="header-tag">🔍 Live Search</span>
          )}
          {serverConfig && (
            <span className="header-tag">
              {serverConfig.availableProviders.length} provider{serverConfig.availableProviders.length !== 1 ? "s" : ""}
            </span>
          )}
          {serverConfig?.ttsEnabled && (
            <button
              className="btn btn-ghost"
              onClick={() => {
                setVoiceOn((v) => {
                  if (v) stopVoice();
                  return !v;
                });
              }}
              style={{ fontSize: ".8rem", padding: "6px 14px" }}
            >
              {voiceOn ? "🔊 Voice On" : "🔇 Voice Off"}
            </button>
          )}
          <button
            className="btn btn-ghost"
            onClick={() => setHistoryOpen(true)}
            style={{ fontSize: ".8rem", padding: "6px 14px", display: "flex", alignItems: "center", gap: 6 }}
            title="View saved debate sessions"
          >
            <span>📜 Sessions</span>
            {savedRunCount > 0 && <span className="header-counter-badge">{savedRunCount}</span>}
          </button>
          {state.status !== "idle" && (
            <button className="btn btn-ghost" onClick={handleReset} style={{ fontSize: ".8rem", padding: "6px 14px" }}>
              ← New Session
            </button>
          )}
        </div>
      </header>

      <main className="app-main">
        {state.status === "idle" && (
          <>
            {resumableSession && (
              <div className="resume-banner">
                <div className="resume-banner-info">
                  <span className="resume-icon">↺</span>
                  <div className="resume-text">
                    <strong>Recent Session Available:</strong>
                    <span className="resume-prompt-preview">
                      {resumableSession.prompt ? `"${resumableSession.prompt.slice(0, 100)}..."` : `Session ${resumableSession.id}`}
                    </span>
                  </div>
                </div>
                <div className="resume-banner-actions">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => handleResumeSavedSession(resumableSession.id)}
                  >
                    Resume
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      localStorage.removeItem("thinktank_active_session");
                      setResumableSession(null);
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            {serverConfig ? (
              <ThinkTankInput serverConfig={serverConfig} onStart={handleStart} />
            ) : configFailed ? (
              <div className="error-screen" role="alert">
                <p>Could not load Think Tank settings.</p>
                <button type="button" className="btn btn-primary" onClick={loadServerConfig}>Retry</button>
              </div>
            ) : <p role="status">Loading Think Tank settings…</p>}
          </>
        )}

        {state.status === "running" && (
          <LiveDebate state={state} />
        )}

        {state.status === "complete" && (
          <FinalResult state={state} onReset={handleReset} />
        )}

        {state.status === "error" && hasPartialProgress && (
          <div className="partial-error-container">
            <div className="partial-error-banner">
              <div className="partial-error-content">
                <span className="partial-error-icon">⚠️</span>
                <div>
                  <strong>Session Interrupted:</strong> {state.error || "An error occurred during debate."}
                  <div className="partial-error-sub">
                    Progress up to this point is preserved: {state.turns.length} agent turns, {state.rounds.length} rounds.
                  </div>
                </div>
              </div>
              <div className="partial-error-actions">
                {state.sessionId && (
                  <a
                    href={`/api/debate/runs/${state.sessionId}/export/markdown`}
                    download
                    className="btn btn-secondary btn-sm"
                  >
                    Export What Was Generated
                  </a>
                )}
                <button className="btn btn-primary btn-sm" onClick={handleReset}>
                  New Debate
                </button>
              </div>
            </div>
            <LiveDebate state={state} />
          </div>
        )}

        {state.status === "error" && !hasPartialProgress && (
          <div className="error-screen">
            <div className="error-icon">❌</div>
            <h2>Session Error</h2>
            <p>{state.error}</p>
            <button className="btn btn-primary" onClick={handleReset}>Try Again</button>
          </div>
        )}
      </main>

      <HistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectRun={openSavedRun}
        currentSessionId={state.sessionId}
      />
    </div>
  );
}
