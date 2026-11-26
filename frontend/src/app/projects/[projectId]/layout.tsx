import AppHeader from "@/components/layout/AppHeader";
import ResourceManager from "@/components/resources/ResourceManager";
import ProjectCalendar from "./calendar/availability/availability-editor";

export default async function ProjectLayout({ children, params }: LayoutProps<"/projects/[projectId]">) {
  const { projectId } = await params;

  return (
    <>
      <AppHeader key={`header:${projectId}`} projectId={projectId} />
      {children}
      <ProjectCalendar key={`calendar:${projectId}`} projectId={projectId} />
      <ResourceManager key={`resources:${projectId}`} projectId={projectId} />
    </>
  );
}
