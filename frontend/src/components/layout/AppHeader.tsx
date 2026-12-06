"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useState } from "react";
import { projectApiPath } from "@/lib/project-access";
import { cn } from "@/lib/utils";

type AppSection = "calendar" | "resources";
type HeaderProject = { id: string; name: string; inviteCode: string };

/**
 * Initials for the avatar: first letters of the first two words, or the first two characters.
 */
function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function ProjectInvite({ code }: { code: string }) {
  const [message, setMessage] = useState("");

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setMessage("Copied to clipboard.");
    } catch {
      // The selectable field also works when the browser blocks clipboard access.
      setMessage("Select the code above to copy it manually.");
    }
  }

  return (
    <details className="relative">
      <summary className="cursor-pointer list-none rounded-md border border-slate-300 px-2 py-1.5 text-sm font-medium hover:bg-slate-100 [&::-webkit-details-marker]:hidden">
        Invite
      </summary>
      <div className="absolute right-0 z-10 mt-2 w-72 max-w-[calc(100vw-4rem)] rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
        <label htmlFor="project-share-code" className="block text-sm font-medium">Project invite code</label>
        <input id="project-share-code" value={code} readOnly onFocus={(event) => event.currentTarget.select()}
          className="mt-2 w-full rounded-md border border-slate-300 bg-slate-50 px-2 py-2 font-mono text-xs" />
        <button type="button" onClick={() => void copyCode()}
          className="mt-2 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700">Copy code</button>
        <p aria-live="polite" className="text-sm text-slate-600 not-empty:mt-2">{message}</p>
      </div>
    </details>
  );
}

/**
 * Shared top bar for project pages: logo (back to home), project name, section tabs, and the signed-in user.
 * It only reads data; access errors are still reported by each page.
 */
export default function AppHeader({ projectId }: { projectId: string }) {
  const active = useSelectedLayoutSegment();
  const [loadedProject, setLoadedProject] = useState<HeaderProject | null>(null);
  const [userName, setUserName] = useState("");
  const base = `/projects/${encodeURIComponent(projectId)}`;
  // While switching projects, show an invite only for the current route's project ID.
  const project = loadedProject?.id === projectId ? loadedProject : null;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/get-session", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { user?: { name?: string; email?: string } } | null;
        if (!controller.signal.aborted) setUserName(body?.user?.name || body?.user?.email || "");
      })
      .catch(() => {});
    fetch(projectApiPath(projectId), { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { project } = (await response.json()) as { project: HeaderProject };
        if (!controller.signal.aborted) setLoadedProject(project);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId]);

  const tabs: Array<{ key: AppSection; label: string; href: string }> = [
    { key: "calendar", label: "Calendar", href: `${base}/calendar/availability` },
    { key: "resources", label: "Resources", href: `${base}/resources` },
  ];

  return (
    <header className="sticky top-0 z-30 h-(--project-header-height) border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-full max-w-[1600px] items-center gap-2 px-3 sm:gap-5 sm:px-7">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold text-slate-900" aria-label="LabSync home">
          <span aria-hidden="true" className="grid size-6 place-items-center rounded-md bg-blue-600 text-[13px] text-white">L</span>
          <span className="hidden sm:inline">LabSync</span>
        </Link>
        {project && (
          <span title={project.name} className="hidden min-w-0 truncate rounded-md border border-slate-200 px-2.5 py-1 text-sm text-slate-700 min-[560px]:block">
            {project.name}
          </span>
        )}
        <nav aria-label="Project sections" className="flex h-full shrink-0 items-stretch">
          {tabs.map((tab) => (
            <Link key={tab.key} href={tab.href} prefetch aria-current={tab.key === active ? "page" : undefined}
              className={cn(
                "flex items-center border-b-2 px-1.5 text-sm font-medium whitespace-nowrap sm:px-3.5",
                tab.key === active
                  ? "border-blue-600 text-slate-900"
                  : "border-transparent text-slate-600 hover:text-slate-900",
              )}>
              {tab.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-4">
          {project && <ProjectInvite key={project.id} code={project.inviteCode} />}
          {userName && (
            <span title={`Signed in as ${userName}`} aria-label={`Signed in as ${userName}`}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-violet-600 text-xs font-semibold text-white">
              {initialsOf(userName)}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
