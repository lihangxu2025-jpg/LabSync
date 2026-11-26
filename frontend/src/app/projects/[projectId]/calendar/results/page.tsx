import type { Metadata } from "next";
import CandidateResults from "@/components/calendar/CandidateResults";
import AppHeader from "@/components/layout/AppHeader";
import { currentTorontoMonday } from "@/lib/toronto-time";

export const metadata: Metadata = { title: "Meeting results · LabSync" };

/**
 * Show ranked meeting times for one project and week.
 * The project comes from the URL. The client component reads ?weekStart=YYYY-MM-DD itself, so a link from
 * another page selects that week, including client-side navigation within the same project.
 * 显示某个项目、某一周排序后的会议候选时间。
 * 项目来自 URL。客户端组件自行读取 ?weekStart=YYYY-MM-DD，因此其他页面的链接可以选定周次，
 * 包括同一项目内的客户端导航。
 */
export default async function MeetingResultsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;

  return (
    <>
      <AppHeader projectId={projectId} active="calendar" />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
        {/* Remount on project change and compute the default week once per request.
            切换项目时重新挂载，默认周次在服务端按请求计算。 */}
        <CandidateResults key={projectId} projectId={projectId} defaultWeekStart={currentTorontoMonday()} />
      </main>
    </>
  );
}
