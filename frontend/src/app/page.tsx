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
 * The current Better Auth session as the header shows it.
 * 页眉显示的当前 Better Auth 会话状态。
 */
type SessionState =
  | { status: "loading" }
  | { status: "signedIn"; name: string }
  | { status: "signedOut" }
  | { status: "unavailable" };

/**
 * Fetch the seeded project in the browser and render its request state.
 * Loading, success, and failure each have a dedicated presentation.
 * 在浏览器中获取 seed 项目，并根据请求状态渲染界面。
 * 加载、成功和失败三种状态分别对应各自的显示内容。
 */
export default function Home() {
  const [state, setState] = useState<ProjectState>({ status: "loading" });
  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");

  // Read the session separately so the project card still loads when auth is not configured.
  // 单独读取会话，认证未配置时项目卡片仍可加载。
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/get-session", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Session request failed with status ${response.status}`);
        const body = (await response.json()) as { user?: { name?: string; email?: string } } | null;
        if (controller.signal.aborted) return;
        // Better Auth returns null without a valid session cookie.
        // 没有有效会话 Cookie 时，Better Auth 返回 null。
        setSession(body?.user
          ? { status: "signedIn", name: body.user.name || body.user.email || "your account" }
          : { status: "signedOut" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSession({ status: "unavailable" });
      });
    return () => controller.abort();
  }, []);

  /**
   * End only this browser's session; other windows with their own cookie stay signed in.
   * 只结束当前浏览器会话；使用各自 Cookie 的其他窗口保持登录。
   */
  async function signOut() {
    setSigningOut(true);
    setSignOutError("");
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`Sign-out failed with status ${response.status}`);
      setSession({ status: "signedOut" });
    } catch {
      setSignOutError("Could not sign out. Try again.");
    } finally {
      setSigningOut(false);
    }
  }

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
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-4xl font-semibold tracking-tight">LabSync</h1>
          <p className="mt-2 text-slate-600">Laboratory resource and meeting coordination</p>
        </div>
        {/* Show who is signed in so two demo windows are easy to tell apart.
            显示当前登录用户，便于区分两个演示窗口。 */}
        <div className="flex flex-wrap items-center gap-3 text-sm" aria-live="polite">
          {session.status === "signedIn" && (
            <>
              <span className="text-slate-700">Signed in as <strong className="font-semibold">{session.name}</strong></span>
              <button type="button" onClick={() => void signOut()} disabled={signingOut}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium hover:bg-slate-100 disabled:opacity-60">
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </>
          )}
          {(session.status === "signedOut" || session.status === "unavailable") && (
            <Link href="/login"
              className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-700">
              Sign in
            </Link>
          )}
          {signOutError && <p role="alert" className="w-full text-red-700">{signOutError}</p>}
        </div>
      </header>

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
              {/* Both links use the project ID returned by the API; they wrap on narrow screens.
                  两个链接都使用接口返回的项目 ID，窄屏时自动换行。 */}
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  href={`/projects/${encodeURIComponent(state.project.id)}/resources`}
                  className="inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
                >
                  Manage Resources
                </Link>
                <Link
                  href={`/projects/${encodeURIComponent(state.project.id)}/calendar/availability`}
                  className="inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
                >
                  Weekly Calendar
                </Link>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
