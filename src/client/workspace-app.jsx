"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./http.js";

function Brand({ light = false }) {
  return (
    <div className={"brand" + (light ? " brand-light" : "")}>
      <span className="brand-icon">
        <img src="/zipyza-symbol.webp" width="31" height="31" alt="" />
      </span>
      <span>
        Zipyza<span className="brand-dot">.</span>
      </span>
    </div>
  );
}

function SignIn({ mode, error, busy, onSignIn, onRetry }) {
  return (
    <main className="auth-layout">
      <section className="auth-form-area">
        <div className="auth-inner">
          <Brand />
          <div className="auth-heading">
            <h1>Sign in to Zipyza</h1>
            <p>Manage your businesses in one workspace.</p>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              onSignIn({
                login: data.get("login"),
                password: data.get("password"),
              });
            }}
          >
            <label htmlFor="login">Email or staff login ID</label>
            <input
              id="login"
              name="login"
              placeholder="you@example.com"
              autoComplete="username"
              required
            />
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              placeholder="Enter your password"
              autoComplete="current-password"
              required
            />
            {error && (
              <p className="auth-error" role="alert">
                {error}{" "}
                {!mode && (
                  <button type="button" onClick={onRetry}>
                    Retry
                  </button>
                )}
              </p>
            )}
            <button
              type="submit"
              className="primary auth-submit"
              disabled={busy || !mode}
            >
              {busy ? "Connecting…" : "Sign in"}
            </button>
          </form>
          {mode === "demo" && (
            <div className="demo-options">
              <p>Local demo workspace</p>
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSignIn({ demoRole: "owner" })}
                >
                  Try as owner
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSignIn({ demoRole: "staff" })}
                >
                  Try as staff
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
      <aside className="auth-aside">
        <div className="auth-aside-copy">
          <Brand light />
          <h2>
            Business
            <br />
            management.
          </h2>
          <p>Tenants, billing, expenses, and restaurant sales.</p>
        </div>
        <div className="auth-graphic" aria-hidden="true">
          <span></span>
          <span></span>
          <span></span>
          <span></span>
        </div>
      </aside>
    </main>
  );
}

function WorkspaceShell({ identity, mode, onSignOut, onExpired }) {
  const [toast, setToast] = useState(null);
  const timeout = useRef(null);
  const layout = useRef(null);
  useEffect(() => {
    let cancelled = false;
    let cleanup;
    async function load() {
      try {
        const { mountWorkspace } = await import("./workspace-views.js");
        if (cancelled) return;
        cleanup = mountWorkspace(layout.current, identity, {
          expired: onExpired,
          mode,
          notify(message, kind = "info") {
            if (cancelled) return;
            clearTimeout(timeout.current);
            setToast({ message, kind });
            timeout.current = setTimeout(
              () => setToast(null),
              kind === "error" ? 8500 : 5000,
            );
          },
        });
      } catch (error) {
        if (!cancelled)
          setToast({
            message: error.message || "The workspace could not load",
            kind: "error",
          });
      }
    }
    void load();
    return () => {
      cancelled = true;
      cleanup?.();
      clearTimeout(timeout.current);
    };
  }, [identity, mode, onExpired]);

  const initials = (identity.name || "Owner")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <div className="shell" id="shell" ref={layout}>
      <button
        className="shade"
        id="shade"
        type="button"
        aria-label="Close navigation"
        tabIndex={-1}
      />
      <aside className="sidebar" id="sidebar" aria-label="Workspace sidebar">
        <div className="sidebar-brand">
          <Brand />
          {mode === "demo" && <span className="demo-status">DEMO</span>}
        </div>
        <nav id="nav" className="nav" aria-label="Workspace navigation" />
        <div className="sidebar-footer">
          <span className="avatar" aria-hidden="true">
            {initials}
          </span>
          <span className="account-caption">
            <strong>{identity.name}</strong>
            <small>
              {identity.owner ? "Workspace owner" : "Staff account"}
            </small>
          </span>
          <button
            id="signout"
            className="icon-button signout"
            aria-label="Sign out"
            title="Sign out"
            type="button"
            onClick={onSignOut}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M10 17l5-5-5-5m5 5H3m9-8h6a3 3 0 013 3v10a3 3 0 01-3 3h-6" />
            </svg>
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="top">
          <button
            id="menu"
            className="icon-button menu"
            type="button"
            aria-label="Open navigation"
            aria-expanded="false"
            aria-controls="sidebar"
          >
            <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <button
            id="back"
            className="icon-button"
            type="button"
            aria-label="Back"
            hidden
          >
            ←
          </button>
          <span id="crumb" className="crumb">
            Workspace
          </span>
          <label id="scope-label" className="scope-select">
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 21h18M6 21V8l6-4 6 4v13m-8 0v-4h4v4m-5-9h.01m6 0h.01" />
            </svg>
            <select id="business" aria-label="Filter by business">
              <option value="">All businesses</option>
            </select>
          </label>
        </header>
        <main
          id="cards"
          className="work"
          aria-label="Workspace content"
          tabIndex={-1}
        />
      </div>
      {toast && (
        <div
          className={"toast " + toast.kind}
          role={toast.kind === "error" ? "alert" : "status"}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

export default function WorkspaceApp() {
  const [identity, setIdentity] = useState(null);
  const [mode, setMode] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const expired = useCallback(() => {
    setIdentity(null);
    setError("Your session ended. Sign in again to continue.");
  }, []);

  const checkSession = useCallback(async (signal) => {
    setBusy(true);
    setError("");
    try {
      const session = await request("/api/session", { signal });
      setMode(session.mode);
      setIdentity(session.identity);
    } catch (cause) {
      if (cause.name !== "AbortError") setError(cause.message);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  async function signIn(values) {
    setBusy(true);
    setError("");
    try {
      const { identity } = await request("/api/session", { body: values });
      setIdentity(identity);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await request("/api/session", { method: "DELETE" });
      setIdentity(null);
      setError("");
    } catch (cause) {
      window.alert(cause.message);
    }
  }

  return identity ? (
    <WorkspaceShell
      identity={identity}
      mode={mode}
      onSignOut={signOut}
      onExpired={expired}
    />
  ) : (
    <SignIn
      mode={mode}
      busy={busy}
      error={error}
      onSignIn={signIn}
      onRetry={() => checkSession()}
    />
  );
}
