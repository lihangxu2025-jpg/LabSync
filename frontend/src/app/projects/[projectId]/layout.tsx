import AppHeader from "@/components/layout/AppHeader";

export default async function ProjectLayout({ children, params }: LayoutProps<"/projects/[projectId]">) {
  const { projectId } = await params;

  return (
    <>
      <AppHeader key={projectId} projectId={projectId} />
      {children}
    </>
  );
}
