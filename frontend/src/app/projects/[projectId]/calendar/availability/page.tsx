import AvailabilityEditor from "./availability-editor";

export default async function AvailabilityPage({
  params,
}: PageProps<"/projects/[projectId]/calendar/availability">) {
  const { projectId } = await params;

  return <AvailabilityEditor projectId={projectId} />;
}
