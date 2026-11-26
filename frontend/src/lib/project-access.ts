/**
 * Decide whether a failed project API response means the person lost access to the whole project.
 * 判断项目接口的失败响应是否表示用户已失去整个项目的访问权限。
 *
 * A 401 always means the session is gone. A 403 whose body is the backend's membership error is lost access
 * on its own. Any other 403 from a project write is ambiguous: the backend also uses it for an untrusted
 * request origin and for actions limited to one member, such as cancelling someone else's meeting or deleting
 * someone else's file. Only those are checked against a protected project read, and only a failed read
 * counts as lost access.
 * 401 始终表示会话已失效。正文为后端成员资格错误的 403 本身就表示失去访问权限。
 * 项目写操作的其他 403 含义不唯一：后端也会因请求来源不受信任，或因操作仅限特定成员
 * （例如取消他人发起的会议、删除他人上传的文件）而返回 403。只有这些 403 会用受保护的项目读取接口复核，
 * 读取也失败时才视为失去访问权限。
 */

export type AccessIssue = "unauthorized" | "forbidden";

/**
 * The exact error the backend sends when the current user is not a project member
 * (requireProjectMember and the calendar writes that recheck membership inside their transaction).
 * 当前用户不是项目成员时后端返回的错误原文（来自 requireProjectMember，以及在事务内复核成员资格的周历写操作）。
 */
export const MEMBERSHIP_REQUIRED_ERROR = "Project membership is required.";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: Fetch = (input, init) => fetch(input, init);

export function projectApiPath(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}`;
}

/**
 * Error carrying a project-wide access issue, so callers can leave the page's data view.
 * 携带项目级访问问题的错误，调用方据此退出页面的数据视图。
 */
export class ProjectAccessError extends Error {
  // A plain field rather than a constructor parameter property, so Node's type stripping can run the tests.
  // 使用普通字段而非构造函数参数属性，使 Node 的类型剥离模式可以直接运行测试。
  readonly issue: AccessIssue;

  constructor(issue: AccessIssue) {
    super(issue === "unauthorized" ? "A valid session is required." : "Project membership is required.");
    this.issue = issue;
  }
}

/**
 * Only this project's own API speaks about project access. Cloud storage, which receives uploads
 * through presigned URLs, returns its own 403s that say nothing about membership.
 * 只有本项目的 API 能说明项目访问权限。云存储通过预签名地址接收上传，其 403 与成员资格无关。
 */
function isProjectApiResponse(response: Response, projectId: string): boolean {
  if (!response.url) return false;
  try {
    const url = new URL(response.url, "http://labsync.invalid");
    const current = typeof window === "undefined" ? null : window.location.origin;
    const sameSite = url.origin === "http://labsync.invalid" || url.origin === current;
    return sameSite && url.pathname.startsWith(`${projectApiPath(projectId)}/`);
  } catch {
    return false;
  }
}

/**
 * Read the protected member list to learn whether the current session can still open the project.
 * Returns null when it can, or when the check itself fails; the caller then keeps its operation error.
 * 读取受保护的成员列表，确认当前会话是否仍能访问项目。
 * 仍可访问或复核本身失败时返回 null，调用方继续显示操作错误。
 */
export async function recheckProjectAccess(projectId: string, fetchImpl: Fetch = defaultFetch): Promise<AccessIssue | null> {
  try {
    const response = await fetchImpl(`${projectApiPath(projectId)}/members`, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status === 401) return "unauthorized";
    if (response.status === 403) return "forbidden";
    return null;
  } catch {
    return null;
  }
}

/**
 * Whether a 403 body is the backend's explicit membership error. Reads a clone, so callers can still read
 * the original body for an operation's own message.
 * 判断 403 正文是否为后端明确的成员资格错误。读取的是副本，调用方仍可读取原始正文获取操作自身的提示。
 */
async function deniesMembership(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as { error?: unknown } | null;
    return body?.error === MEMBERSHIP_REQUIRED_ERROR;
  } catch {
    return false;
  }
}

/**
 * Classify a project API response: "unauthorized" for 401; "forbidden" for a 403 that states the membership
 * error, or for another 403 confirmed by the membership check; otherwise null so the operation's own message
 * is shown. An explicit membership 403 never calls /members, so a failing check cannot keep stale data on screen.
 * 对项目接口响应分类：401 返回 "unauthorized"；明确为成员资格错误的 403，或经成员资格复核确认的其他 403，
 * 返回 "forbidden"；其他情况返回 null，由调用方显示该操作自己的提示。明确的成员资格 403 不会请求 /members，
 * 因此复核失败也不会让旧数据留在屏幕上。
 */
export async function projectAccessIssue(
  projectId: string,
  response: Response,
  fetchImpl: Fetch = defaultFetch,
): Promise<AccessIssue | null> {
  if (response.ok || !isProjectApiResponse(response, projectId)) return null;
  if (response.status === 401) return "unauthorized";
  if (response.status !== 403) return null;
  if (await deniesMembership(response)) return "forbidden";
  return recheckProjectAccess(projectId, fetchImpl);
}

/**
 * Throw ProjectAccessError when a project API response means the project is no longer accessible.
 * 当项目接口响应表示项目已不可访问时，抛出 ProjectAccessError。
 */
export async function throwIfProjectAccessLost(projectId: string, response: Response, fetchImpl: Fetch = defaultFetch) {
  const issue = await projectAccessIssue(projectId, response, fetchImpl);
  if (issue) throw new ProjectAccessError(issue);
}
