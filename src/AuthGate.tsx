import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

type Phase = "loading" | "login" | "ready" | "error";

interface SessionInfo {
  authenticated: boolean;
  loginEnabled: boolean;
  authDisabled: boolean;
}

const card: React.CSSProperties = {
  maxWidth: 430,
  margin: 0,
  padding: 32,
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  boxShadow: "var(--shadow-lg)",
  color: "var(--text)",
};

/**
 * Gates the app behind /api/auth. The session lives in an HttpOnly cookie, so every same-origin
 * fetch and the EventSource debate stream carry it automatically; nothing here stores the key.
 * A 401 from any other /api call (expired session) sends the user back to the login form.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [loginEnabled, setLoginEnabled] = useState(true);
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    setPhase("loading");
    try {
      const res = await fetch("/api/auth/session", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = (await res.json()) as SessionInfo;
      setLoginEnabled(info.loginEnabled);
      setPhase(info.authenticated || info.authDisabled ? "ready" : "login");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not reach the server");
      setPhase("error");
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  // Expired or revoked session: any non-auth /api call returning 401 re-shows the login form.
  useEffect(() => {
    const original = window.fetch;
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const res = await original(...args);
      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].pathname : args[0].url;
      if (res.status === 401 && url.includes("/api/") && !url.includes("/api/auth/")) {
        setMessage("Your session expired. Please sign in again.");
        setPhase("login");
      }
      return res;
    };
    return () => { window.fetch = original; };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      if (res.ok) {
        setKey("");
        setPhase("ready");
      } else if (res.status === 429) {
        const body = (await res.json().catch(() => ({}))) as { retryAfterSec?: number };
        const mins = Math.max(1, Math.ceil((body.retryAfterSec ?? 60) / 60));
        setMessage(`Too many failed attempts. Try again in about ${mins} minute${mins === 1 ? "" : "s"}.`);
      } else {
        setMessage("Invalid access key.");
      }
    } catch {
      setMessage("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setMessage("");
    setPhase("login");
  };

  if (phase === "ready") {
    return (
      <>
        {children}
        <button
          onClick={() => void signOut()}
          className="auth-signout"
        >
          Sign out
        </button>
      </>
    );
  }

  if (phase === "loading") return <div className="auth-loading" style={{ ...card, textAlign: "center", color: "var(--text2)" }}>Loading Think Tank…</div>;

  if (phase === "error") {
    return (
      <div className="auth-loading" style={card}>
        <p style={{ marginBottom: 12 }}>Could not check your session ({message}).</p>
        <button className="btn btn-primary" onClick={() => void check()}>Retry</button>
      </div>
    );
  }

  return (
    <main className="auth-shell">
      <section className="auth-copy">
        <img src="/thinktank-mark.svg" alt="" className="auth-brand-mark" />
        <span className="hero-eyebrow"><span className="hero-eyebrow-dot" /> THINK TANK</span>
        <h1>Better answers<br /><span>start with a challenge.</span></h1>
        <p>Explore an idea from every angle. Bring your own documents or code, watch each round unfold, and keep the result.</p>
        <div className="auth-benefits"><span>✳ Multi-agent debate</span><span>▤ Your sources, in context</span><span>↗ Reviewable results</span></div>
      </section>
      <form className="auth-card" onSubmit={(e) => void submit(e)} style={card}>
      <span className="section-eyebrow">YOUR WORKSPACE</span>
      <h2>Welcome back</h2>
      {loginEnabled ? (
        <>
          <p style={{ color: "var(--text2)", fontSize: 14, marginBottom: 22 }}>Enter your access key to continue to Think Tank.</p>
          <label className="auth-label" htmlFor="access-key">Access key</label>
          <input
            id="access-key"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Access key"
            aria-label="Access key"
            className="auth-key-input"
          />
          <button type="submit" className="auth-submit" disabled={busy || !key}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </>
      ) : (
        <p style={{ color: "var(--text2)", fontSize: 14 }}>Browser sign-in is not enabled on this server. Use an API key.</p>
      )}
      {message && <p role="alert" style={{ marginTop: 12, color: "var(--red)", fontSize: 13 }}>{message}</p>}
      </form>
    </main>
  );
}
