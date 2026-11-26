"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

type AppSection = "calendar" | "resources";

/**
 * Initials for the avatar: first letters of the first two words, or the first two characters.
 * 头像中显示的缩写：取前两个单词的首字母，只有一个单词时取前两个字符。
 */
function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Shared top bar for project pages: logo (back to home), project name, section tabs, and the signed-in user.
 * It only reads data; access errors are still reported by each page.
 * 项目页面共用的顶栏：logo（返回首页）、项目名称、分区标签和当前登录用户。
 * 顶栏只读取数据，访问错误仍由各页面自行提示。
 */
export default function AppHeader({ projectId }: { projectId: string }) {
  const active = useSelectedLayoutSegment();
  const [projectName, setProjectName] = useState("");
  const [userName, setUserName] = useState("");
  const base = `/projects/${encodeURIComponent(projectId)}`;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/get-session", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { user?: { name?: string; email?: string } } | null;
        if (!controller.signal.aborted) setUserName(body?.user?.name || body?.user?.email || "");
      })
      .catch(() => {});
    // The API has no project-by-ID read yet, so the name is shown only for the seeded demo project.
    // 接口暂无按 ID 读取项目的方法，因此只为 seed 示例项目显示名称。
    fetch("/api/demo/project", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { project } = (await response.json()) as { project?: { id: string; name: string } };
        if (!controller.signal.aborted && project?.id === projectId) setProjectName(project.name);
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
      <div className="mx-auto flex h-full max-w-[1600px] items-center gap-3 px-3 sm:gap-5 sm:px-7">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold text-slate-900" aria-label="LabSync home">
          <span aria-hidden="true" className="grid size-6 place-items-center rounded-md bg-blue-600 text-[13px] text-white">L</span>
          <span className="hidden sm:inline">LabSync</span>
        </Link>
        {projectName && (
          <span className="hidden min-w-0 truncate rounded-md border border-slate-200 px-2.5 py-1 text-sm text-slate-700 min-[560px]:block">
            {projectName}
          </span>
        )}
        <nav aria-label="Project sections" className="flex h-full shrink-0 items-stretch">
          {tabs.map((tab) => (
            <Link key={tab.key} href={tab.href} prefetch aria-current={tab.key === active ? "page" : undefined}
              className={cn(
                "flex items-center border-b-2 px-2.5 text-sm font-medium whitespace-nowrap sm:px-3.5",
                tab.key === active
                  ? "border-blue-600 text-slate-900"
                  : "border-transparent text-slate-600 hover:text-slate-900",
              )}>
              {tab.label}
            </Link>
          ))}
        </nav>
        {userName && (
          <span title={`Signed in as ${userName}`} aria-label={`Signed in as ${userName}`}
            className="ml-auto grid size-8 shrink-0 place-items-center rounded-full bg-violet-600 text-xs font-semibold text-white">
            {initialsOf(userName)}
          </span>
        )}
      </div>
    </header>
  );
}
