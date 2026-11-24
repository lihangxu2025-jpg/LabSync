"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Project fields displayed from the Express demo response.
 * 页面从 Express 示例接口响应中读取并展示的项目字段。
 */
type Project = {
  id: string;
  slug: string;
  name: string;
  description: string;
};

/**
 * Associate the project payload with a successfully completed request.
 * 将项目数据与请求成功状态关联，供渲染时进行类型检查。
 */
type ProjectState =
  | { status: "loading" }
  | { status: "ready"; project: Project }
  | { status: "error" };

/**
 * Fetch the seeded project in the browser and render its request state.
 * Loading, success, and failure each have a dedicated presentation.
 * 在浏览器中获取 seed 项目，并根据请求状态渲染界面。
 * 加载、成功和失败三种状态分别对应各自的显示内容。
 */
export default function Home() {
  const [state, setState] = useState<ProjectState>({ status: "loading" });

  // Tie the request to this effect so cleanup can cancel work from an older mount.
  // 将请求绑定到当前 effect，清理时可以取消较早一次挂载发出的请求。
  useEffect(() => {
    const controller = new AbortController();

    /**
     * Load the current demo project and update state while this request is active.
     * 读取当前示例项目，并在请求仍有效时更新页面状态。
     */
    async function loadProject() {
      try {
        // Next.js forwards this same-origin URL to Express. Read current API data.
        // Next.js 将此同源地址转发给 Express，请求获取当前的接口数据。
        const response = await fetch("/api/demo/project", {
          cache: "no-store",
          signal: controller.signal,
        });

        // Treat HTTP failures as errors before interpreting the success payload.
        // 先检查 HTTP 状态，将失败响应交给错误处理，再解析成功数据。
        if (!response.ok) {
          throw new Error(`Project request failed with status ${response.status}`);
        }

        const { project }: { project: Project } = await response.json();
        // Check again after reading the body because cleanup may have run meanwhile.
        // 读取响应体期间可能已经触发清理，因此更新状态前再次检查请求。
        if (!controller.signal.aborted) setState({ status: "ready", project });
      } catch {
        // Show failures only for the request that still belongs to the mounted page.
        // 仅当请求仍属于当前挂载的页面时，显示失败状态。
        if (!controller.signal.aborted) setState({ status: "error" });
      }
    }

    void loadProject();
    // Cancel the fetch and prevent its completion from updating a superseded effect.
    // 清理时取消请求，防止旧 effect 的请求完成后更新页面状态。
    return () => controller.abort();
  }, []);

  return (
    <main className="mx-auto max-w-2xl px-6 py-12 sm:py-20">
      <h1 className="text-4xl font-semibold tracking-tight">LabSync</h1>
      <p className="mt-2 text-slate-600">Laboratory resource and meeting coordination</p>

      <Card className="mt-8 border-slate-200">
        {/* Announce asynchronous status changes to assistive technology.
            向辅助技术播报异步请求的状态变化。 */}
        <CardContent aria-live="polite">
          {/* Keep progress visible until the API request completes.
              在 API 请求完成之前持续显示加载提示。 */}
          {state.status === "loading" && <p>Loading the demo project…</p>}
          {/* Provide a visible failure message with a recovery action.
              显示失败消息，并提示用户检查 API 和 seed 数据。 */}
          {state.status === "error" && (
            <p role="alert" className="text-red-700">
              Could not load the demo project. Check that the API is running and the database has been seeded.
            </p>
          )}
          {/* Render the values returned by Express after the database query succeeds.
              数据库查询成功后，展示 Express 返回的项目字段。 */}
          {state.status === "ready" && (
            <>
              <h2 className="text-xl font-semibold">{state.project.name}</h2>
              <p className="mt-2 text-slate-600">{state.project.description}</p>
              <p className="mt-4 font-mono text-sm text-slate-500">{state.project.slug}</p>
              <Link
                href={`/projects/${state.project.id}/resources`}
                className="mt-5 inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
              >
                Manage Resources
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
