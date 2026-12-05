import type { Metadata } from "next";
import CandidateResults from "@/components/calendar/CandidateResults";
import { currentTorontoMonday } from "@/lib/toronto-time";

export const metadata: Metadata = { title: "Meeting results · LabSync" };

/**
 * Show ranked meeting times for one project and week.
 * The project comes from the URL. The client component reads ?weekStart=YYYY-MM-DD itself, so a link from
 * another page selects that week, including client-side navigation within the same project.
 */
export default async function MeetingResultsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
      {/* Remount on project change and compute the default week once per request. */}
      <CandidateResults key={projectId} projectId={projectId} defaultWeekStart={currentTorontoMonday()} />
    </main>
  );
}
