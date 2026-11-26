import AppHeader from "@/components/layout/AppHeader";
import ResourceManager from "@/components/resources/ResourceManager";

type ResourcePageProps = {
  params: Promise<{ projectId: string }>;
};

export default async function ResourcesPage({ params }: ResourcePageProps) {
  const { projectId } = await params;

  return (
    <>
      <AppHeader projectId={projectId} active="resources" />
      <main className="mx-auto max-w-[1600px] px-3 py-5 sm:px-7 sm:py-6">
        <ResourceManager projectId={projectId} />
      </main>
    </>
  );
}
