import Link from "next/link";

import ResourceManager from "@/components/resources/ResourceManager";

type ResourcePageProps = {
  params: Promise<{ projectId: string }>;
};

export default async function ResourcesPage({ params }: ResourcePageProps) {
  const { projectId } = await params;

  return (
    <main className="mx-auto max-w-5xl px-6 py-12">
      <Link href="/" className="text-sm text-slate-600 hover:underline">
        Back to home
      </Link>

      <h1 className="mt-6 text-3xl font-semibold">Resource Management</h1>

      <p className="mt-2 text-slate-600">
        Manage experiments and shared files for your laboratory project.
      </p>

      <ResourceManager projectId={projectId} />
    </main>
  );
}
