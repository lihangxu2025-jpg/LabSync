import AppHeader from "@/components/layout/AppHeader";
import ResourceManager from "@/components/resources/ResourceManager";

export default async function ProjectLayout({ children, params }: LayoutProps<"/projects/[projectId]">) {
  const { projectId } = await params;

  return (
    <>
      <AppHeader key={`header:${projectId}`} projectId={projectId} />
      {children}
      <ResourceManager key={`resources:${projectId}`} projectId={projectId} />
    </>
  );
}
