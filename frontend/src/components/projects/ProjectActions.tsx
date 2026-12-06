"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Card, CardContent } from "@/components/ui/card";

type Action = "create" | "join";

const inputClass = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base read-only:bg-slate-50";

export default function ProjectActions({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [action, setAction] = useState<Action | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Guard against a second submit before React disables the button.
  const activeRequest = useRef<AbortController | null>(null);

  // Stop handling the response when the form unmounts, such as on sign-out.
  useEffect(() => () => activeRequest.current?.abort(), []);

  function selectAction(next: Action | null) {
    setAction(next);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || activeRequest.current) return;

    const form = new FormData(event.currentTarget);
    const creating = action === "create";
    const payload = creating
      ? { name: form.get("name"), description: form.get("description") }
      : { inviteCode: form.get("inviteCode") };
    const controller = new AbortController();
    activeRequest.current = controller;
    setError("");
    setPending(true);

    try {
      const response = await fetch(creating ? "/api/projects" : "/api/projects/join", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      const result = await response.json().catch(() => null) as { project?: { id: string }; error?: string } | null;
      if (controller.signal.aborted) return;
      if (response.ok && result?.project?.id) {
        window.location.assign(`/projects/${encodeURIComponent(result.project.id)}/resources`);
        return;
      }
      const message = response.status === 400 || response.status === 404 ? result?.error : undefined;
      setError(message ?? (creating ? "Could not create the project. Try again." : "Could not join the project. Try again."));
    } catch {
      if (controller.signal.aborted) return;
      setError("Could not reach LabSync. Try again.");
    }

    activeRequest.current = null;
    setPending(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => selectAction("create")} disabled={pending} aria-expanded={action === "create"}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60">
          Create project
        </button>
        <button type="button" onClick={() => selectAction("join")} disabled={pending} aria-expanded={action === "join"}
          className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-60">
          Join project
        </button>
      </div>

      {action && (
        <Card className="border-slate-200">
          <CardContent>
            <h3 className="text-lg font-semibold">{action === "create" ? "New project" : "Join with an invite code"}</h3>
            <form key={action} method="post" onSubmit={submit} className="mt-4 space-y-4" aria-busy={pending}>
              {action === "create" ? (
                <>
                  <div className="space-y-1">
                    <label htmlFor="project-name" className="block text-sm font-medium">Project name</label>
                    <input id="project-name" name="name" required maxLength={100} readOnly={pending} className={inputClass} />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="project-description" className="block text-sm font-medium">Description (optional)</label>
                    <textarea id="project-description" name="description" rows={2} maxLength={500} readOnly={pending} className={inputClass} />
                  </div>
                </>
              ) : (
                <div className="space-y-1">
                  <label htmlFor="project-invite" className="block text-sm font-medium">Invite code</label>
                  <input id="project-invite" name="inviteCode" autoComplete="off" autoCapitalize="none" spellCheck={false}
                    required readOnly={pending} className={inputClass} />
                </div>
              )}
              {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
              <div className="flex gap-3">
                <button type="submit" disabled={pending}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60">
                  {pending ? "Working…" : action === "create" ? "Create" : "Join"}
                </button>
                <button type="button" disabled={pending} onClick={() => selectAction(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-60">
                  Cancel
                </button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
