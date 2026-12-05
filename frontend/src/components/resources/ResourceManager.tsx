"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import SignInLink from "@/components/auth/SignInLink";
import { readProjectList } from "@/lib/project-read";
import { cn } from "@/lib/utils";
import { ProjectAccessError, throwIfProjectAccessLost, type AccessIssue } from "@/lib/project-access";

type Experiment = {
  id: string;
  name: string;
  description: string | null;
};

type Resource = {
  id: string;
  experimentId: string | null;
  title: string;
  type: string;
  mimeType: string;
  sizeBytes: string | null;
  uploadedBy?: string;
  createdAt?: string;
};

/** A file or an experiment waiting for, or going through, delete confirmation. */
type Deletion = {
  kind: "resource" | "experiment";
  id: string;
  title: string;
  phase: "ready" | "pending" | "deleting";
  error?: string;
};

const operationNoticeDelayMs = 250;
const eventReconnectDelayMs = 3_000;

export default function ResourceManager({ projectId }: { projectId: string }) {
  const visible = useSelectedLayoutSegment() === "resources";

  return (
    <main hidden={!visible} className="mx-auto flex max-w-[1600px] flex-col px-3 py-3 sm:px-7 [@media(min-height:30rem)]:project-viewport">
      <ResourceView projectId={projectId} visible={visible} />
    </main>
  );
}

function ResourceView({ projectId, visible }: { projectId: string; visible: boolean }) {
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [resourceList, setResourceList] = useState<{ path: string; resources: Resource[] } | null>(null);
  const [experimentRefresh, setExperimentRefresh] = useState(0);
  const [resourceRefresh, setResourceRefresh] = useState(0);
  const [visit, setVisit] = useState(0);
  const [experimentsLoaded, setExperimentsLoaded] = useState(false);
  const [experimentReadFailed, setExperimentReadFailed] = useState(false);
  const [failedResourcePath, setFailedResourcePath] = useState<string | null>(null);
  const listAccess = useRef(new AbortController());
  const experimentWriteRevision = useRef(0);
  const initialReadFinished = useRef(false);
  const wasVisible = useRef(visible);
  // 401 and 403 get their own messages; other failures keep the generic one.
  const [accessIssue, setAccessIssue] = useState<AccessIssue | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [selectedExperiment, setSelectedExperiment] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadType, setUploadType] = useState("document");
  const [uploadExperiment, setUploadExperiment] = useState("");
  const [uploading, setUploading] = useState(false);
  const [showUploadProgress, setShowUploadProgress] = useState(false);
  const uploadInFlight = useRef(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadMessage, setUploadMessage] = useState("");
  const [createError, setCreateError] = useState("");
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const deleteInFlight = useRef(false);
  // Uploader names for the file table; the list still works if this read fails.
  const [memberNames, setMemberNames] = useState<Record<string, string>>({});
  const uploadDialogRef = useRef<HTMLDialogElement>(null);
  const experimentDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const resourceListTitleRef = useRef<HTMLHeadingElement>(null);
  const deletePending = deletion !== null && deletion.phase !== "ready";
  const projectPath = `/api/projects/${encodeURIComponent(projectId)}`;
  const resourcePath = `${projectPath}/resources${selectedExperiment ? `?experimentId=${encodeURIComponent(selectedExperiment)}` : ""}`;
  // A previous list can stay cached while switching filters. Only show rows for the active request path.
  const currentResourceList = resourceList?.path === resourcePath ? resourceList : null;
  const resources = currentResourceList?.resources ?? [];
  const hasLoaded = experimentsLoaded && resourceList !== null;
  const resourceReadFailed = failedResourcePath === resourcePath;
  const loading = !experimentsLoaded || (!currentResourceList && !resourceReadFailed);
  // After loading the page once, a failed filter read should keep open forms mounted and offer a retry.
  const error = (experimentReadFailed && !experimentsLoaded) || (resourceReadFailed && resourceList === null);
  const refreshFailed = experimentReadFailed || resourceReadFailed;

  const refreshBothLists = useCallback(() => {
    setExperimentRefresh((current) => current + 1);
    setResourceRefresh((current) => current + 1);
  }, []);

  useLayoutEffect(() => {
    if (!visible) {
      uploadDialogRef.current?.close();
      experimentDialogRef.current?.close();
      deleteDialogRef.current?.close();
      setDeletion(null);
    }
  }, [visible]);

  useLayoutEffect(() => {
    const dialog = deleteDialogRef.current;
    if (visible && deletion && dialog && !dialog.open) {
      dialog.showModal();
      deleteCancelRef.current?.focus({ preventScroll: true });
    }
  }, [visible, deletion]);

  useEffect(() => {
    // Keep the current list visible while revalidating after a tab switch.
    if (visible && !wasVisible.current && initialReadFinished.current) setVisit((current) => current + 1);
    wasVisible.current = visible;
  }, [visible]);

  /**
   * Leave the resource view when the session (401) or project membership (confirmed 403) is gone,
   * dropping experiments and files loaded under the old access.
   * Operation-level 403s, such as deleting another member's file, never reach this function.
   */
  const showAccessIssue = useCallback((issue: AccessIssue) => {
    listAccess.current.abort();
    deleteDialogRef.current?.close();
    setDeletion(null);
    setExperiments([]);
    setExperimentsLoaded(false);
    setResourceList(null);
    initialReadFinished.current = true;
    setUploadMessage("");
    setUploadError("");
    setCreateError("");
    setAccessIssue(issue);
  }, []);

  useEffect(() => {
    if (listAccess.current.signal.aborted) {
      // Start fresh before the list effects run on a new visit. Older reads still hold the aborted controller.
      listAccess.current = new AbortController();
      setAccessIssue(null);
    }
  }, [visit]);

  useEffect(() => {
    const access = listAccess.current;
    if (access.signal.aborted) return;
    const controller = new AbortController();
    const writeRevision = experimentWriteRevision.current;
    const isCurrent = () => !controller.signal.aborted && !access.signal.aborted;
    setExperimentReadFailed(false);

    async function loadExperiments() {
      try {
        const result = await readProjectList<{ experiments: Experiment[] }>(
          `${projectPath}/experiments`, controller.signal, access, showAccessIssue,
        );
        // A read started before a confirmed write may contain an older experiment list.
        if (!isCurrent() || writeRevision !== experimentWriteRevision.current) return;
        if (!result.ok) throw new Error("Failed to load experiments.");
        const nextExperiments = result.payload.experiments;
        const experimentIds = new Set(nextExperiments.map(({ id }) => id));
        setExperiments(nextExperiments);
        setExperimentsLoaded(true);
        // Preserve the upload draft and clear its destination only if the experiment is gone.
        setUploadExperiment((current) => experimentIds.has(current) ? current : "");
        // Resetting a deleted selection starts a new unfiltered resource read.
        setSelectedExperiment((current) => experimentIds.has(current) ? current : "");
      } catch {
        if (isCurrent() && writeRevision === experimentWriteRevision.current) setExperimentReadFailed(true);
      }
    }

    void loadExperiments();
    return () => controller.abort();
  }, [projectPath, experimentRefresh, visit, showAccessIssue]);

  useEffect(() => {
    const access = listAccess.current;
    if (access.signal.aborted) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && !access.signal.aborted;
    setFailedResourcePath(null);

    async function loadResources() {
      try {
        const result = await readProjectList<{ resources: Resource[] }>(
          resourcePath, controller.signal, access, showAccessIssue,
        );
        if (!isCurrent()) return;
        if (!result.ok) throw new Error("Failed to load resources.");
        setResourceList({ path: resourcePath, resources: result.payload.resources });
      } catch {
        if (isCurrent()) setFailedResourcePath(resourcePath);
      } finally {
        if (isCurrent()) initialReadFinished.current = true;
      }
    }

    void loadResources();
    return () => controller.abort();
  }, [resourcePath, resourceRefresh, visit, showAccessIssue]);

  useEffect(() => {
    if (!visible || accessIssue) return;

    const eventsPath = `${projectPath}/events`;
    let stream: EventSource;
    let reconnectTimer: number | undefined;

    function connect() {
      stream = new EventSource(eventsPath);
      // The stream has no replay, so every connection rereads both lists to recover missed changes.
      stream.addEventListener("open", refreshBothLists);
      stream.addEventListener("resources.changed", (event) => {
        try {
          const change: unknown = JSON.parse(event.data)?.change;
          if (change === "experiments") {
            setExperimentRefresh((current) => current + 1);
            return;
          }
          if (change === "resources") {
            setResourceRefresh((current) => current + 1);
            return;
          }
        } catch {
          // An invalid payload falls back to refreshing both lists, like an older server's empty payload.
        }
        refreshBothLists();
      });
      stream.addEventListener("error", () => {
        if (stream.readyState !== EventSource.CLOSED) return;
        // Check access through the list APIs and retry terminal failures, such as an HTTP proxy error.
        refreshBothLists();
        reconnectTimer = window.setTimeout(connect, eventReconnectDelayMs);
      });
    }

    connect();
    window.addEventListener("online", refreshBothLists);
    return () => {
      stream.close();
      window.clearTimeout(reconnectTimer);
      window.removeEventListener("online", refreshBothLists);
    };
  }, [projectPath, visible, accessIssue, refreshBothLists]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/projects/${encodeURIComponent(projectId)}/members`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data = (await response.json()) as { members?: Array<{ userId: string; name: string }> };
        if (!controller.signal.aborted && data.members) {
          setMemberNames(Object.fromEntries(data.members.map(({ userId, name }) => [userId, name])));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId, visit]);

  async function handleCreateExperiment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 200 || description.length > 2000) {
      setCreateError("Enter a valid name and description.");
      return;
    }

    setCreating(true);
    setCreateError("");

    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/experiments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: trimmedName, description }),
        },
      );

      await throwIfProjectAccessLost(projectId, response);
      if (!response.ok) {
        throw new Error("Failed to create experiment.");
      }

      const { experiment } = (await response.json()) as { experiment: Experiment };
      experimentWriteRevision.current += 1;
      setExperiments((current) => [experiment, ...current.filter(({ id }) => id !== experiment.id)]);
      setExperimentRefresh((current) => current + 1);
      setName("");
      setDescription("");
      experimentDialogRef.current?.close();
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      setCreateError("Could not create experiment. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  async function handleUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploadInFlight.current) return;

    if (!uploadFile || !uploadTitle.trim() || !uploadType.trim()) {
      setUploadError("Select a file and enter its title and type.");
      return;
    }

    uploadInFlight.current = true;
    const noticeTimer = window.setTimeout(() => setShowUploadProgress(true), operationNoticeDelayMs);
    setUploading(true);
    setUploadError("");
    setUploadMessage("");

    const base = `/api/projects/${encodeURIComponent(projectId)}/resources`;
    const mimeType = uploadFile.type || "application/octet-stream";

    try {
      const initResponse = await fetch(`${base}/uploads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: uploadTitle.trim(),
          type: uploadType.trim(),
          mimeType,
          ...(uploadExperiment ? { experimentId: uploadExperiment } : {}),
        }),
      });

      await throwIfProjectAccessLost(projectId, initResponse);
      if (initResponse.status === 404 && uploadExperiment) {
        // Refresh the choices and keep the selected file so the user can retry with a valid destination.
        setExperimentRefresh((current) => current + 1);
        throw new Error("That experiment is no longer available. Choose an experiment or upload without one.");
      }
      if (!initResponse.ok) {
        throw new Error("Could not initialize the upload.");
      }

      const { resource, uploadUrl }: {
        resource: { id: string };
        uploadUrl: string;
      } = await initResponse.json();

      const fileResponse = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": mimeType },
        body: uploadFile,
      });

      // This response comes from cloud storage, not the project API, so a 403 here is a storage
      // rejection (for example an expired upload link), never a membership change.
      if (!fileResponse.ok) {
        throw new Error(fileResponse.status === 403
          ? "Cloud storage rejected the upload. The upload link may have expired; try again."
          : "File upload failed.");
      }

      const completeResponse = await fetch(
        `${base}/${encodeURIComponent(resource.id)}/complete`,
        { method: "POST" },
      );

      await throwIfProjectAccessLost(projectId, completeResponse);
      if (!completeResponse.ok) {
        // A member who did not start this upload gets the server's reason.
        const body = (await completeResponse.json().catch(() => null)) as { error?: string } | null;
        throw new Error(completeResponse.status === 403 && body?.error
          ? body.error
          : "Could not confirm the uploaded file.");
      }

      setUploadMessage("File uploaded successfully.");
      uploadDialogRef.current?.close();
      setUploadFile(null);
      setUploadTitle("");
      if (fileInputRef.current) fileInputRef.current.value = "";

      // Reload through the active filter's effect so changing filters cancels this read too.
      setResourceRefresh((current) => current + 1);
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      setUploadError(
        error instanceof Error ? error.message : "Unexpected upload error.",
      );
    } finally {
      window.clearTimeout(noticeTimer);
      uploadInFlight.current = false;
      setShowUploadProgress(false);
      setUploading(false);
    }
  }

  async function handleDownload(resourceId: string) {
    try {
      const base = `/api/projects/${encodeURIComponent(projectId)}/resources`;
      const response = await fetch(
        `${base}/${encodeURIComponent(resourceId)}/download`,
      );

      await throwIfProjectAccessLost(projectId, response);
      if (!response.ok) {
        throw new Error("Could not prepare the download.");
      }

      const data: { downloadUrl: string } = await response.json();
      window.location.assign(data.downloadUrl);
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      window.alert("Download failed. Please try again.");
    }
  }

  function openDelete({ id, title }: Resource) {
    if (!deleteInFlight.current) setDeletion({ kind: "resource", id, title, phase: "ready" });
  }

  function openDeleteExperiment({ id, name }: Experiment) {
    if (!deleteInFlight.current) setDeletion({ kind: "experiment", id, title: name, phase: "ready" });
  }

  function closeDelete() {
    if (deleteInFlight.current) return;
    deleteDialogRef.current?.close();
    setDeletion(null);
  }

  async function handleDelete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deletion || deleteInFlight.current) return;

    const { kind, id: targetId, title } = deletion;
    deleteInFlight.current = true;
    setDeletion({ kind, id: targetId, title, phase: "pending" });
    const noticeTimer = window.setTimeout(() => {
      setDeletion((current) => current && { ...current, phase: "deleting" });
    }, operationNoticeDelayMs);

    const base = `/api/projects/${encodeURIComponent(projectId)}/${kind === "experiment" ? "experiments" : "resources"}`;

    try {
      const response = await fetch(
        `${base}/${encodeURIComponent(targetId)}`,
        { method: "DELETE" },
      );

      // A member deleting someone else's file also gets 403; the membership check keeps the page.
      await throwIfProjectAccessLost(projectId, response);
      // An experiment someone else already deleted (404) is gone either way.
      if (!response.ok && !(kind === "experiment" && response.status === 404)) {
        if (kind === "experiment") {
          // 409: the experiment still has files; the server says what to do.
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(response.status === 409 && body?.error ? body.error : "Could not delete the experiment.");
        }
        if (response.status === 403) {
          throw new Error("Only the uploader can delete this file.");
        }
        throw new Error("Could not delete the file.");
      }

      if (deleteDialogRef.current?.open) {
        deleteDialogRef.current.close();
        resourceListTitleRef.current?.focus({ preventScroll: true });
      }
      setDeletion(null);
      if (kind === "experiment") {
        // Keep a list read that started before this delete from bringing the experiment back.
        experimentWriteRevision.current += 1;
        setExperiments((current) => current.filter((experiment) => experiment.id !== targetId));
        setUploadExperiment((current) => (current === targetId ? "" : current));
        setSelectedExperiment((current) => (current === targetId ? "" : current));
        setExperimentRefresh((current) => current + 1);
      } else {
        setResourceList((current) => current && {
          ...current,
          resources: current.resources.filter((resource) => resource.id !== targetId),
        });
        setResourceRefresh((current) => current + 1);
      }
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      setDeletion((current) => current && {
        ...current,
        phase: "ready",
        error: error instanceof Error ? error.message : "Delete failed.",
      });
    } finally {
      window.clearTimeout(noticeTimer);
      deleteInFlight.current = false;
    }
  }

  const selected = experiments.find((experiment) => experiment.id === selectedExperiment) ?? null;
  const experimentNames = Object.fromEntries(experiments.map((experiment) => [experiment.id, experiment.name]));
  const totalBytes = resources.reduce((sum, resource) => sum + Number(resource.sizeBytes ?? 0), 0);

  function openUpload() {
    // Preselect the experiment being viewed; "All resources" starts with No experiment.
    if (!uploadInFlight.current) setUploadExperiment(selected?.id ?? "");
    setUploadError("");
    uploadDialogRef.current?.showModal();
  }

  function closeUpload() {
    if (!uploadInFlight.current) uploadDialogRef.current?.close();
  }

  function openNewExperiment() {
    setCreateError("");
    experimentDialogRef.current?.showModal();
  }

  const heading = (
    <header className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-x-5 gap-y-2">
      <div className="min-w-0 lg:flex lg:flex-wrap lg:items-baseline lg:gap-x-4">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Resources</h1>
        <p className="text-sm text-slate-600">Experiments and the files your lab shares.</p>
      </div>
      {!accessIssue && !error && (
        <div className="flex w-full gap-2 sm:w-auto">
          <button type="button" className={cn(secondaryButton, "flex-1 sm:flex-none")} disabled={!hasLoaded} onClick={openNewExperiment}>
            <span aria-hidden="true">+</span> New experiment
          </button>
          <button type="button" className={cn(primaryButton, "flex-1 sm:flex-none")} disabled={!hasLoaded} onClick={openUpload}>
            <span aria-hidden="true">↑</span> Upload
          </button>
        </div>
      )}
    </header>
  );

  if (accessIssue === "unauthorized") {
    return (
      <>
        {heading}
        <div role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">
          <p>You are not signed in. Sign in to manage this project&apos;s resources.</p>
          <SignInLink className="mt-3" />
        </div>
      </>
    );
  }

  if (accessIssue === "forbidden") {
    return (
      <>
        {heading}
        <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">
          You are signed in, but your account does not have access to this project.
        </p>
      </>
    );
  }

  if (error) {
    return (
      <>
        {heading}
        <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">
          Could not load project resources. Please check your access.
        </p>
      </>
    );
  }

  return (
    <>
      {heading}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] items-start gap-5 min-[900px]:grid-cols-[240px_minmax(0,1fr)] min-[900px]:grid-rows-[minmax(0,1fr)]">
        <nav aria-label="Filter by experiment"
          className="flex min-w-0 gap-1.5 overflow-x-auto pb-1 min-[900px]:max-h-full min-[900px]:flex-col min-[900px]:gap-0.5 min-[900px]:overflow-visible min-[900px]:pb-0">
          <ExperimentLink active={selectedExperiment === ""} label="All resources" badge="≡"
            badgeClass="bg-slate-100 text-slate-600" onSelect={() => setSelectedExperiment("")} />
          <div className="mt-4 mb-1 hidden shrink-0 items-center justify-between px-2.5 min-[900px]:flex">
            <span className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Experiments</span>
            <button type="button" onClick={openNewExperiment} aria-label="New experiment" disabled={!hasLoaded}
              className="grid size-6 place-items-center rounded-md text-slate-500 enabled:hover:bg-slate-200/60 enabled:hover:text-slate-800 disabled:opacity-50">+</button>
          </div>
          <div className="contents min-[900px]:flex min-[900px]:min-h-0 min-[900px]:flex-col min-[900px]:gap-0.5 min-[900px]:overflow-y-auto min-[900px]:overscroll-y-contain">
            {experiments.map((experiment) => (
              <ExperimentLink key={experiment.id} active={selectedExperiment === experiment.id} label={experiment.name}
                badge={experimentInitials(experiment.name)} badgeClass={experimentColor(experiment.id)}
                onSelect={() => setSelectedExperiment(experiment.id)} />
            ))}
            {hasLoaded && experiments.length === 0 && (
              <button type="button" onClick={openNewExperiment}
                className="hidden px-2.5 py-1.5 text-left text-sm text-slate-500 hover:text-slate-800 min-[900px]:block">
                Create your first experiment to group files.
              </button>
            )}
          </div>
        </nav>

        <section aria-labelledby="resource-list-title" className="flex max-h-full min-h-0 min-w-0 flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="shrink-0 border-b border-slate-200 px-4 py-4 sm:px-5">
            <div className="flex items-start justify-between gap-3">
              <h2 ref={resourceListTitleRef} id="resource-list-title" tabIndex={-1} className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">
                {selected ? selected.name : "All resources"}
              </h2>
              {selected && (
                <button type="button" onClick={() => openDeleteExperiment(selected)}
                  aria-label={`Delete experiment ${selected.name}`}
                  className="shrink-0 rounded-md px-2.5 py-1 text-sm font-medium text-red-700 hover:bg-red-50">
                  Delete experiment
                </button>
              )}
            </div>
            <p className="mt-0.5 text-sm text-slate-600">
              {selected ? selected.description || "No description." : "Every file shared in this project."}
            </p>
            <div className="mt-2 flex min-h-5 items-center justify-between gap-3 text-xs">
              <p className="flex shrink-0 gap-3 text-slate-500">
                {!loading && currentResourceList && (
                  <>
                    <span>{resources.length} {resources.length === 1 ? "file" : "files"}</span>
                    {totalBytes > 0 && <span>{formatBytes(totalBytes)}</span>}
                  </>
                )}
              </p>
              <p role="status" className={cn("text-right", refreshFailed ? "text-amber-900" : "text-emerald-700")}>
                {refreshFailed ? (
                  <>
                    Could not update the resources. {" "}
                    <button type="button" className="font-medium underline" onClick={refreshBothLists}>
                      Retry update
                    </button>
                  </>
                ) : uploadMessage}
              </p>
            </div>
          </div>

          <div role="region" aria-label="Resource files" tabIndex={0}
            className="max-h-[65dvh] min-h-0 overflow-auto overscroll-contain rounded-b-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 [@media(min-height:30rem)]:max-h-none">
            {loading ? (
              <p role="status" className="px-5 py-12 text-center text-sm text-slate-600">Loading resources...</p>
            ) : !currentResourceList ? null : resources.length === 0 ? (
              <div className="px-5 py-14 text-center">
                <div aria-hidden="true" className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-blue-50 text-2xl text-blue-600">↑</div>
                <h3 className="font-semibold">{selected ? "No files in this experiment yet" : "Share your first file"}</h3>
                <p className="mx-auto mt-1 max-w-sm text-sm text-slate-600">
                  Upload protocols, datasets, or images so everyone on the project works from the same version.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <button type="button" className={primaryButton} onClick={openUpload}>Upload a file</button>
                  {!selected && <button type="button" className={secondaryButton} onClick={openNewExperiment}>Create experiment</button>}
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[640px] text-sm">
                <thead className="sticky top-0 z-10 bg-white shadow-[0_1px_0_#e2e8f0]">
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th scope="col" className="px-4 py-2.5 font-medium sm:px-5">Name</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Type</th>
                    <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">Experiment</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Uploaded by</th>
                    <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">Date</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Size</th>
                    <th scope="col" className="px-4 py-2.5 sm:px-5"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {resources.map((resource) => {
                    const icon = fileIcon(resource);
                    const uploader = resource.uploadedBy ? memberNames[resource.uploadedBy] : undefined;
                    return (
                      <tr key={resource.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 sm:px-5">
                          <div className="flex items-center gap-3">
                            <span aria-hidden="true" className={cn("grid size-9 shrink-0 place-items-center rounded-lg text-[10px] font-bold", icon.className)}>
                              {icon.label}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-medium">{resource.title}</p>
                              <p className="truncate text-xs text-slate-500">{resource.mimeType}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-700 capitalize">{resource.type}</span>
                        </td>
                        <td className="hidden px-3 py-3 text-slate-600 lg:table-cell">
                          {resource.experimentId ? experimentNames[resource.experimentId] ?? "—" : "—"}
                        </td>
                        <td className="px-3 py-3">
                          {uploader ? (
                            <span className="flex items-center gap-2">
                              <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600">
                                {uploader.trim().charAt(0).toUpperCase()}
                              </span>
                              <span className="truncate">{uploader}</span>
                            </span>
                          ) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="hidden px-3 py-3 whitespace-nowrap text-slate-600 lg:table-cell">
                          {resource.createdAt ? formatDate(resource.createdAt) : "—"}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap text-slate-600 tabular-nums">
                          {resource.sizeBytes ? formatBytes(Number(resource.sizeBytes)) : "—"}
                        </td>
                        <td className="px-4 py-3 sm:px-5">
                          <div className="flex justify-end gap-1">
                            <button type="button" onClick={() => void handleDownload(resource.id)}
                              aria-label={`Download ${resource.title}`}
                              className="rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100">
                              Download
                            </button>
                            <button type="button" onClick={() => openDelete(resource)}
                              aria-label={`Delete ${resource.title}`}
                              className="rounded-md px-2.5 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50">
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      <dialog ref={deleteDialogRef} aria-labelledby="delete-dialog-title" aria-describedby="delete-dialog-description"
        onCancel={(event) => { event.preventDefault(); closeDelete(); }}
        className={cn(dialogClass, "max-w-md")}>
        {deletion && (
          <form onSubmit={handleDelete} aria-busy={deletePending}>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 id="delete-dialog-title" className="font-semibold">
                {deletion.kind === "experiment" ? "Delete experiment?" : "Delete file?"}
              </h2>
              <button type="button" aria-label="Close" aria-disabled={deletePending || undefined} onClick={closeDelete}
                className="grid size-8 place-items-center rounded-md text-slate-500 hover:bg-slate-100">✕</button>
            </div>
            <div className="space-y-3 px-5 py-4">
              <p id="delete-dialog-description" className="text-sm text-slate-600">
                This permanently removes <strong className="font-medium text-slate-900 [overflow-wrap:anywhere]">{deletion.title}</strong> from the project.
                {deletion.kind === "experiment" && " Only an experiment with no files can be deleted."}
              </p>
              {deletion.error && <p role="alert" className="text-sm text-red-700">{deletion.error}</p>}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
              <button type="button" ref={deleteCancelRef} className={secondaryButton} aria-disabled={deletePending || undefined}
                onClick={closeDelete}>Cancel</button>
              <button type="submit" aria-disabled={deletePending || undefined}
                className={cn(primaryButton, "min-w-28 bg-red-600 enabled:hover:bg-red-700")}>
                {deletion.phase === "deleting" ? "Deleting…" : deletion.kind === "experiment" ? "Delete experiment" : "Delete file"}
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog ref={experimentDialogRef} aria-labelledby="experiment-dialog-title" className={cn(dialogClass, "max-w-md")}>
        <form onSubmit={handleCreateExperiment}>
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 id="experiment-dialog-title" className="font-semibold">New experiment</h2>
            <button type="button" aria-label="Close" onClick={() => experimentDialogRef.current?.close()}
              className="grid size-8 place-items-center rounded-md text-slate-500 hover:bg-slate-100">✕</button>
          </div>
          <div className="space-y-4 px-5 py-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium" htmlFor="experiment-name">Experiment name</label>
              <input id="experiment-name" value={name} onChange={(event) => setName(event.target.value)}
                maxLength={200} required className={inputClass} placeholder="Cell growth study" />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium" htmlFor="experiment-description">
                Description <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <textarea id="experiment-description" value={description} onChange={(event) => setDescription(event.target.value)}
                maxLength={2000} rows={3} className={cn(inputClass, "py-2")}
                placeholder="Track HeLa proliferation under three media conditions." />
            </div>
            {createError && <p role="alert" className="text-sm text-red-700">{createError}</p>}
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
            <button type="button" className={secondaryButton} onClick={() => experimentDialogRef.current?.close()}>Cancel</button>
            <button type="submit" disabled={creating} className={primaryButton}>
              {creating ? "Creating..." : "Create experiment"}
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={uploadDialogRef} aria-labelledby="upload-dialog-title"
        onCancel={(event) => { if (uploadInFlight.current) event.preventDefault(); }}
        className={cn(dialogClass, "max-w-lg")}>
        <form onSubmit={handleUpload} aria-busy={uploading}>
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 id="upload-dialog-title" className="font-semibold">Upload a file</h2>
            <button type="button" aria-label="Close" aria-disabled={uploading || undefined} onClick={closeUpload}
              className="grid size-8 place-items-center rounded-md text-slate-500 hover:bg-slate-100">✕</button>
          </div>
          <div className="space-y-4 px-5 py-4">
            <label htmlFor="upload-file"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (!file || uploadInFlight.current || !fileInputRef.current) return;
                fileInputRef.current.files = event.dataTransfer.files;
                setUploadFile(file);
                setUploadTitle(file.name);
              }}
              className={cn(
                "flex h-28 flex-col items-center justify-center gap-1 rounded-xl border-[1.5px] border-dashed border-blue-200 bg-blue-50/50 px-4 text-center text-sm text-slate-600 focus-within:border-blue-600",
                uploading ? "cursor-wait" : "cursor-pointer hover:border-blue-300",
              )}>
              <span aria-hidden="true" className="text-xl text-blue-600">↑</span>
              {uploadFile ? (
                <>
                  <span className="flex max-w-full items-center gap-2">
                    <span className="truncate font-medium text-slate-900" title={uploadFile.name}>{uploadFile.name}</span>
                    <span className="shrink-0 text-xs">{formatBytes(uploadFile.size)}</span>
                  </span>
                  <span className="text-xs font-medium text-blue-700">Choose another file</span>
                </>
              ) : (
                <span>Drag a file here or <span className="font-medium text-blue-700">choose a file</span></span>
              )}
              <input id="upload-file" ref={fileInputRef} type="file" aria-label="Choose a file" required disabled={uploading} className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  setUploadFile(file);
                  setUploadTitle(file?.name ?? "");
                }} />
            </label>
            <div>
              <label htmlFor="upload-title" className="mb-1.5 block text-sm font-medium">Resource title</label>
              <input id="upload-title" value={uploadTitle} onChange={(event) => setUploadTitle(event.target.value)}
                maxLength={200} required disabled={uploading} className={inputClass} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="upload-type" className="mb-1.5 block text-sm font-medium">Resource type</label>
                <select id="upload-type" value={uploadType} onChange={(event) => setUploadType(event.target.value)}
                  disabled={uploading} className={inputClass}>
                  <option value="document">Document</option>
                  <option value="dataset">Dataset</option>
                  <option value="image">Image</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label htmlFor="upload-experiment" className="mb-1.5 block text-sm font-medium">
                  Experiment <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <select id="upload-experiment" value={uploadExperiment} onChange={(event) => setUploadExperiment(event.target.value)}
                  disabled={uploading} className={inputClass}>
                  <option value="">No experiment</option>
                  {experiments.map((experiment) => (
                    <option key={experiment.id} value={experiment.id}>{experiment.name}</option>
                  ))}
                </select>
              </div>
            </div>
            {uploadError && <p role="alert" className="text-sm text-red-700">{uploadError}</p>}
          </div>
          <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
            <button type="button" className={secondaryButton} aria-disabled={uploading || undefined} onClick={closeUpload}>Cancel</button>
            <button type="submit" disabled={!uploadFile} aria-disabled={uploading || undefined} className={cn(primaryButton, "min-w-28")}>
              {showUploadProgress ? "Uploading…" : "Upload file"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

const dialogClass = "m-auto w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/45";
const secondaryButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 enabled:hover:bg-slate-50 disabled:opacity-50";
const primaryButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white enabled:hover:bg-blue-700 disabled:opacity-50";
const inputClass = "block min-h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";
const EXPERIMENT_COLORS = [
  "bg-teal-50 text-teal-800",
  "bg-orange-50 text-orange-800",
  "bg-violet-50 text-violet-800",
  "bg-amber-50 text-amber-800",
  "bg-sky-50 text-sky-800",
  "bg-pink-50 text-pink-800",
];

/**
 * One entry in the experiment list: a sidebar row on wide screens, a chip on narrow ones.
 */
function ExperimentLink({ active, label, badge, badgeClass, onSelect }: {
  active: boolean;
  label: string;
  badge: string;
  badgeClass: string;
  onSelect: () => void;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onSelect}
      className={cn(
        "flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm min-[900px]:w-full",
        "max-[899px]:border max-[899px]:bg-white",
        active
          ? "bg-white font-medium text-slate-900 shadow-[0_0_0_1px_rgb(226_232_240)] max-[899px]:border-blue-500"
          : "text-slate-600 hover:bg-slate-200/50 max-[899px]:border-slate-200",
      )}>
      <span aria-hidden="true" className={cn("grid size-6 shrink-0 place-items-center rounded-md text-[10px] font-semibold", badgeClass)}>
        {badge}
      </span>
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

function experimentInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)).toUpperCase();
}

/** A stable badge color per experiment. */
function experimentColor(id: string) {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return EXPERIMENT_COLORS[hash % EXPERIMENT_COLORS.length];
}

function fileIcon({ type, mimeType }: { type: string; mimeType: string }) {
  if (mimeType === "application/pdf") return { label: "PDF", className: "bg-red-50 text-red-700" };
  if (type === "image" || mimeType.startsWith("image/")) return { label: "IMG", className: "bg-blue-50 text-blue-700" };
  if (type === "dataset" || /csv|spreadsheet|excel/.test(mimeType)) return { label: "DATA", className: "bg-emerald-50 text-emerald-700" };
  if (type === "document") return { label: "DOC", className: "bg-sky-50 text-sky-700" };
  return { label: "FILE", className: "bg-slate-100 text-slate-600" };
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatDate(iso: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Toronto" })
    .format(new Date(iso));
}
