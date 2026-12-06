"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ProjectActions from "@/components/projects/ProjectActions";
import { Card, CardContent } from "@/components/ui/card";

type Project = {
  id: string;
  name: string;
  description: string;
};

type ProjectState =
  | { status: "loading" }
  | { status: "ready"; projects: Project[] }
  | { status: "error" };

/**
 * The current Better Auth session as the header shows it.
 */
type SessionState =
  | { status: "loading" }
  | { status: "signedIn"; name: string }
  | { status: "signedOut" }
  | { status: "unavailable" };

export default function Home() {
  const [state, setState] = useState<ProjectState>({ status: "loading" });
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const [projectRetry, setProjectRetry] = useState(0);
  const signedIn = session.status === "signedIn";

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/get-session", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Session request failed with status ${response.status}`);
        const body = (await response.json()) as { user?: { name?: string; email?: string } } | null;
        if (controller.signal.aborted) return;
        // Better Auth returns null without a valid session cookie.
        setSession(body?.user
          ? { status: "signedIn", name: body.user.name || body.user.email || "your account" }
          : { status: "signedOut" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSession({ status: "unavailable" });
      });
    return () => controller.abort();
  }, []);

  /**
   * End only this browser's session; other windows with their own cookie stay signed in.
   */
  async function signOut() {
    setSigningOut(true);
    setSignOutError("");
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`Sign-out failed with status ${response.status}`);
      setSession({ status: "signedOut" });
      setState({ status: "loading" });
    } catch {
      setSignOutError("Could not sign out. Try again.");
    } finally {
      setSigningOut(false);
    }
  }

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();

    async function loadProjects() {
      try {
        const response = await fetch("/api/projects", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setSession({ status: "signedOut" });
          return;
        }
        if (!response.ok) throw new Error(`Project list request failed with status ${response.status}`);
        const { projects }: { projects: Project[] } = await response.json();
        if (!controller.signal.aborted) setState({ status: "ready", projects });
      } catch {
        if (!controller.signal.aborted) setState({ status: "error" });
      }
    }

    void loadProjects();
    return () => controller.abort();
  }, [signedIn, projectRetry]);

  return (
    <main className="mx-auto max-w-3xl px-6 py-12 sm:py-20">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-4xl font-semibold tracking-tight">LabSync</h1>
          <p className="mt-2 text-slate-600">Laboratory resource and meeting coordination</p>
        </div>
        {/* Show who is signed in so two demo windows are easy to tell apart. */}
        <div className="flex flex-wrap items-center gap-3 text-sm" aria-live="polite">
          {session.status === "signedIn" && (
            <>
              <span className="text-slate-700">Signed in as <strong className="font-semibold">{session.name}</strong></span>
              <button type="button" onClick={() => void signOut()} disabled={signingOut}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium hover:bg-slate-100 disabled:opacity-60">
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </>
          )}
          {(session.status === "signedOut" || session.status === "unavailable") && (
            <Link href="/login"
              className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-700">
              Sign in
            </Link>
          )}
          {signOutError && <p role="alert" className="w-full text-red-700">{signOutError}</p>}
        </div>
      </header>

      <section className="mt-8 space-y-4" aria-labelledby="my-projects">
        <h2 id="my-projects" className="text-2xl font-semibold tracking-tight">My projects</h2>
        {session.status === "loading" && <p role="status" className="text-slate-600">Checking your session…</p>}
        {session.status === "signedOut" && <p className="text-slate-600">Sign in to create or join a project.</p>}
        {session.status === "unavailable" && <p role="alert" className="text-red-700">LabSync could not check your session. Reload to try again.</p>}
        {signedIn && (
          <>
            <ProjectActions onSessionExpired={() => setSession({ status: "signedOut" })} />
            {state.status === "loading" && <p role="status" className="text-slate-600">Loading your projects…</p>}
            {state.status === "error" && (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-red-700">Could not load your projects.</p>
                <button type="button" className="text-sm font-medium underline underline-offset-2" onClick={() => {
                  setState({ status: "loading" });
                  setProjectRetry((attempt) => attempt + 1);
                }}>Try again</button>
              </div>
            )}
            {state.status === "ready" && state.projects.length === 0 && (
              <p className="text-slate-600">You don’t belong to any projects yet.</p>
            )}
            {state.status === "ready" && state.projects.map((project) => {
              const href = `/projects/${encodeURIComponent(project.id)}`;
              return (
                <Card key={project.id} className="border-slate-200">
                  <CardContent>
                    <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">{project.name}</h3>
                    {project.description && <p className="mt-1 text-slate-600 [overflow-wrap:anywhere]">{project.description}</p>}
                    <div className="mt-4 flex flex-wrap gap-4 text-sm font-medium">
                      <Link href={`${href}/resources`} className="underline underline-offset-2">Resources</Link>
                      <Link href={`${href}/calendar/availability`} className="underline underline-offset-2">Calendar</Link>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </>
        )}
      </section>
    </main>
  );
}
