/**
 * Decide whether a failed project API response means the person lost access to the whole project.
 *
 * A 401 always means the session is gone. A 403 whose body is the backend's membership error is lost access
 * on its own. Any other 403 from a project write is ambiguous: the backend also uses it for an untrusted
 * request origin and for actions limited to one member, such as cancelling someone else's meeting or deleting
 * someone else's file. Only those are checked against a protected project read, and only a failed read
 * counts as lost access.
 */

export type AccessIssue = "unauthorized" | "forbidden";

/**
 * The exact error the backend sends when the current user is not a project member
 * (requireProjectMember and the calendar writes that recheck membership inside their transaction).
 */
export const MEMBERSHIP_REQUIRED_ERROR = "Project membership is required.";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: Fetch = (input, init) => fetch(input, init);

export function projectApiPath(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}`;
}

/**
 * Error carrying a project-wide access issue, so callers can leave the page's data view.
 */
export class ProjectAccessError extends Error {
  // A plain field rather than a constructor parameter property, so Node's type stripping can run the tests.
  readonly issue: AccessIssue;

  constructor(issue: AccessIssue) {
    super(issue === "unauthorized" ? "A valid session is required." : "Project membership is required.");
    this.issue = issue;
  }
}

/**
 * Only this project's own API speaks about project access. Cloud storage, which receives uploads
 * through presigned URLs, returns its own 403s that say nothing about membership.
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
 */
export async function throwIfProjectAccessLost(projectId: string, response: Response, fetchImpl: Fetch = defaultFetch) {
  const issue = await projectAccessIssue(projectId, response, fetchImpl);
  if (issue) throw new ProjectAccessError(issue);
}
