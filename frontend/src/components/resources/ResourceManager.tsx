"use client";

import { useEffect, useRef, useState } from "react";
import SignInLink from "@/components/auth/SignInLink";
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
};

type ResourceManagerProps = {
  projectId: string;
};

export default function ResourceManager({ projectId }: ResourceManagerProps) {
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // 401 and 403 get their own messages; other failures keep the generic one.
  // 401 和 403 使用各自的提示，其他失败沿用通用提示。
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
  const [uploadError, setUploadError] = useState("");
  const [uploadMessage, setUploadMessage] = useState("");
  const [createError, setCreateError] = useState("");

  /**
   * Leave the resource view when the session (401) or project membership (confirmed 403) is gone,
   * dropping experiments and files loaded under the old access.
   * Operation-level 403s, such as deleting another member's file, never reach this function.
   * 会话（401）或项目成员资格（经复核的 403）失效时退出资源视图，并清除旧权限下加载的实验和文件。
   * 操作级 403（例如删除其他成员的文件）不会进入此函数。
   */
  function showAccessIssue(issue: AccessIssue) {
    setExperiments([]);
    setResources([]);
    setUploadMessage("");
    setUploadError("");
    setCreateError("");
    setAccessIssue(issue);
  }

  useEffect(() => {
    const controller = new AbortController();

    async function loadData() {
      setLoading(true);
      setError("");
      setAccessIssue(null);

      try {
        const base = `/api/projects/${encodeURIComponent(projectId)}`;

        const [experimentsResponse, resourcesResponse] = await Promise.all([
          fetch(`${base}/experiments`, {
            signal: controller.signal,
            cache: "no-store",
          }),
          fetch(
            `${base}/resources${selectedExperiment ? `?experimentId=${encodeURIComponent(selectedExperiment)}` : ""}`,
            {
              signal: controller.signal,
              cache: "no-store",
            },
          ),
        ]);

        const statuses = [experimentsResponse.status, resourcesResponse.status];
        if (statuses.includes(401) || statuses.includes(403)) {
          if (!controller.signal.aborted) {
            // Drop data from an earlier session so it is not shown without access.
            // 清除之前会话加载的数据，失去权限后不再显示。
            setExperiments([]);
            setResources([]);
            setAccessIssue(statuses.includes(401) ? "unauthorized" : "forbidden");
          }
          return;
        }
        if (!experimentsResponse.ok || !resourcesResponse.ok) {
          throw new Error("Failed to load project data.");
        }

        const experimentsData = await experimentsResponse.json();
        const resourcesData = await resourcesResponse.json();

        if (!controller.signal.aborted) {
          setExperiments(experimentsData.experiments);
          setResources(resourcesData.resources);
        }
      } catch {
        if (!controller.signal.aborted) {
          setResources([]);
          setError("Could not load project resources. Please check your access.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void loadData();
    return () => controller.abort();
  }, [projectId, selectedExperiment]);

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

      const data: { experiment: Experiment } = await response.json();
      setExperiments((current) => [data.experiment, ...current]);
      setName("");
      setDescription("");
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

    if (!uploadFile || !uploadTitle.trim() || !uploadType.trim()) {
      setUploadError("Select a file and enter its title and type.");
      return;
    }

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
      // 该响应来自云存储而非项目接口，因此这里的 403 是存储拒绝（例如上传链接过期），与成员资格无关。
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
        // 不是该上传发起人的成员会看到服务端给出的原因。
        const body = (await completeResponse.json().catch(() => null)) as { error?: string } | null;
        throw new Error(completeResponse.status === 403 && body?.error
          ? body.error
          : "Could not confirm the uploaded file.");
      }

      setUploadMessage("File uploaded successfully.");
      setUploadFile(null);
      setUploadTitle("");
      if (fileInputRef.current) fileInputRef.current.value = "";

      const listUrl = `${base}${selectedExperiment
        ? `?experimentId=${encodeURIComponent(selectedExperiment)}`
        : ""}`;

      try {
        const listResponse = await fetch(listUrl, { cache: "no-store" });
        await throwIfProjectAccessLost(projectId, listResponse);
        if (!listResponse.ok) {
          throw new Error("Resource list refresh failed.");
        }

        const data: { resources: Resource[] } = await listResponse.json();
        setResources(data.resources);
      } catch (error) {
        if (error instanceof ProjectAccessError) {
          showAccessIssue(error.issue);
          return;
        }
        setUploadMessage(
          "File uploaded successfully. Refresh the page to update the resource list.",
        );
      }
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      setUploadError(
        error instanceof Error ? error.message : "Unexpected upload error.",
      );
    } finally {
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

  async function handleDelete(resourceId: string) {
    if (!window.confirm("Are you sure you want to delete this file?")) {
      return;
    }

    const base = `/api/projects/${encodeURIComponent(projectId)}/resources`;

    try {
      const response = await fetch(
        `${base}/${encodeURIComponent(resourceId)}`,
        { method: "DELETE" },
      );

      // A member deleting someone else's file also gets 403; the membership check keeps the page.
      // 成员删除他人文件时也会收到 403；成员资格复核会让页面保持可用。
      await throwIfProjectAccessLost(projectId, response);
      if (!response.ok) {
        if (response.status === 403) {
          throw new Error("Only the uploader can delete this file.");
        }
        throw new Error("Could not delete the file.");
      }

      setResources((current) =>
        current.filter((resource) => resource.id !== resourceId),
      );
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      window.alert(
        error instanceof Error ? error.message : "Delete failed.",
      );
    }
  }

  if (loading) return <p className="mt-8 text-slate-600">Loading resources...</p>;

  if (accessIssue === "unauthorized") {
    return (
      <div role="alert" className="mt-8 text-red-700">
        <p>You are not signed in. Sign in to manage this project&apos;s resources.</p>
        <SignInLink className="mt-3" />
      </div>
    );
  }

  if (accessIssue === "forbidden") {
    return (
      <p role="alert" className="mt-8 text-red-700">
        You are signed in, but your account does not have access to this project.
      </p>
    );
  }

  if (error) {
    return (
      <p role="alert" className="mt-8 text-red-700">
        {error}
      </p>
    );
  }

  return (
    <div className="mt-8 space-y-10">
      <section>
        <h2 className="text-xl font-semibold">Experiments</h2>

        <form onSubmit={handleCreateExperiment} className="mt-4 space-y-3 rounded-lg border p-4">
          <label className="block text-sm font-medium" htmlFor="experiment-name">
            Experiment name
          </label>
          <input
            id="experiment-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
            required
            className="w-full rounded-md border px-3 py-2"
            placeholder="e.g. Cell growth study"
          />

          <label className="block text-sm font-medium" htmlFor="experiment-description">
            Description (optional)
          </label>
          <textarea
            id="experiment-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={2000}
            rows={3}
            className="w-full rounded-md border px-3 py-2"
            placeholder="Briefly describe the experiment"
          />

          {createError && (
            <p role="alert" className="text-sm text-red-700">{createError}</p>
          )}

          <button
            type="submit"
            disabled={creating}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {creating ? "Creating..." : "Create Experiment"}
          </button>
        </form>

        {experiments.length === 0 ? (
          <p className="mt-3 text-slate-500">No experiments yet.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {experiments.map((experiment) => (
              <div key={experiment.id} className="rounded-lg border p-4">
                <h3 className="font-medium">{experiment.name}</h3>
                {experiment.description && (
                  <p className="mt-1 text-sm text-slate-600">
                    {experiment.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="text-xl font-semibold">Upload a File</h2>

        <form onSubmit={handleUpload} className="mt-4 space-y-4 rounded-lg border p-4">
          <div>
            <label htmlFor="upload-file" className="block text-sm font-medium">
              Choose file
            </label>
            <input
              id="upload-file"
              ref={fileInputRef}
              type="file"
              required
              disabled={uploading}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                setUploadFile(file);
                setUploadTitle(file?.name ?? "");
              }}
              className="mt-2 block w-full text-sm"
            />
          </div>

          <div>
            <label htmlFor="upload-title" className="block text-sm font-medium">
              Resource title
            </label>
            <input
              id="upload-title"
              value={uploadTitle}
              onChange={(event) => setUploadTitle(event.target.value)}
              maxLength={200}
              required
              disabled={uploading}
              className="mt-2 w-full rounded-md border px-3 py-2"
            />
          </div>

          <div>
            <label htmlFor="upload-type" className="block text-sm font-medium">
              Resource type
            </label>
            <select
              id="upload-type"
              value={uploadType}
              onChange={(event) => setUploadType(event.target.value)}
              disabled={uploading}
              className="mt-2 w-full rounded-md border px-3 py-2"
            >
              <option value="document">Document</option>
              <option value="dataset">Dataset</option>
              <option value="image">Image</option>
              <option value="other">Other</option>
            </select>
          </div>

          <div>
            <label htmlFor="upload-experiment" className="block text-sm font-medium">
              Experiment (optional)
            </label>
            <select
              id="upload-experiment"
              value={uploadExperiment}
              onChange={(event) => setUploadExperiment(event.target.value)}
              disabled={uploading}
              className="mt-2 w-full rounded-md border px-3 py-2"
            >
              <option value="">No experiment</option>
              {experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>
                  {experiment.name}
                </option>
              ))}
            </select>
          </div>

          {uploadError && (
            <p role="alert" className="text-sm text-red-700">{uploadError}</p>
          )}
          {uploadMessage && (
            <p role="status" className="text-sm text-green-700">{uploadMessage}</p>
          )}

          <button
            type="submit"
            disabled={uploading || !uploadFile}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {uploading ? "Uploading..." : "Upload File"}
          </button>
        </form>
      </section>

      <section>
        <h2 className="text-xl font-semibold">Shared Resources</h2>

        <label htmlFor="experiment-filter" className="mt-4 block text-sm font-medium">
          Filter by experiment
        </label>
        <select
          id="experiment-filter"
          value={selectedExperiment}
          onChange={(event) => setSelectedExperiment(event.target.value)}
          className="mt-2 w-full rounded-md border px-3 py-2 sm:max-w-sm"
        >
          <option value="">All experiments</option>
          {experiments.map((experiment) => (
            <option key={experiment.id} value={experiment.id}>
              {experiment.name}
            </option>
          ))}
        </select>

        {resources.length === 0 ? (
          <p className="mt-3 text-slate-500">No resources available.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {resources.map((resource) => (
              <div
                key={resource.id}
                className="flex items-center justify-between rounded-lg border p-4"
              >
                <div>
                  <h3 className="font-medium">{resource.title}</h3>
                  <p className="mt-1 text-sm text-slate-500">
                    {resource.type}
                    {resource.sizeBytes && ` · ${resource.sizeBytes} bytes`}
                  </p>
                </div>

                <div className="ml-4 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownload(resource.id)}
                    className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-slate-50"
                  >
                    Download
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDelete(resource.id)}
                    className="rounded-md border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
