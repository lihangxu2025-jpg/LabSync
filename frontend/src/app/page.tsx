"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";

/** Project fields displayed from the Express demo response. */
type Project = {
  slug: string;
  name: string;
  description: string;
};

/** Associate the project payload with a successfully completed request. */
type ProjectState =
  | { status: "loading" }
  | { status: "ready"; project: Project }
  | { status: "error" };

/**
 * Fetch the seeded project in the browser and render its request state.
 * Loading, success, and failure each have a dedicated presentation.
 */
export default function Home() {
  const [state, setState] = useState<ProjectState>({ status: "loading" });

  // Tie the request to this effect so cleanup can cancel work from an older mount.
  useEffect(() => {
    const controller = new AbortController();

    /** Load the current demo project and update state while this request is active. */
    async function loadProject() {
      try {
        // Next.js forwards this same-origin URL to Express. Read current API data.
        const response = await fetch("/api/demo/project", {
          cache: "no-store",
          signal: controller.signal,
        });

        // Treat HTTP failures as errors before interpreting the success payload.
        if (!response.ok) {
          throw new Error(`Project request failed with status ${response.status}`);
        }

        const { project }: { project: Project } = await response.json();
        // Check again after reading the body because cleanup may have run meanwhile.
        if (!controller.signal.aborted) setState({ status: "ready", project });
      } catch {
        // Show failures only for the request that still belongs to the mounted page.
        if (!controller.signal.aborted) setState({ status: "error" });
      }
    }

    void loadProject();
    // Cancel the fetch and prevent its completion from updating a superseded effect.
    return () => controller.abort();
  }, []);

  return (
    <main className="mx-auto max-w-2xl px-6 py-12 sm:py-20">
      <h1 className="text-4xl font-semibold tracking-tight">LabSync</h1>
      <p className="mt-2 text-slate-600">Laboratory resource and meeting coordination</p>

      <Card className="mt-8 border-slate-200">
        {/* Announce asynchronous status changes to assistive technology. */}
        <CardContent aria-live="polite">
          {/* Keep progress visible until the API request completes. */}
          {state.status === "loading" && <p>Loading the demo project…</p>}
          {/* Provide a visible failure message with a recovery action. */}
          {state.status === "error" && (
            <p role="alert" className="text-red-700">
              Could not load the demo project. Check that the API is running and the database has been seeded.
            </p>
          )}
          {/* Render the values returned by Express after the database query succeeds. */}
          {state.status === "ready" && (
            <>
              <h2 className="text-xl font-semibold">{state.project.name}</h2>
              <p className="mt-2 text-slate-600">{state.project.description}</p>
              <p className="mt-4 font-mono text-sm text-slate-500">{state.project.slug}</p>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
