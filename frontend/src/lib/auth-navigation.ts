/**
 * Helpers for sending people to /login and back to the page they came from.
 */

const LOGIN_PATH = "/login";
const MAX_RETURN_LENGTH = 2048;

/**
 * Accept only same-site paths such as /projects/x/calendar/results?weekStart=2026-11-16.
 * Anything else, including //host, absolute URLs, backslashes, and /login itself, falls back to the home page.
 */
export function safeReturnPath(value: string | string[] | null | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || raw.length > MAX_RETURN_LENGTH) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  // Control characters could change how the browser reads the path.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "/";

  const base = "http://labsync.invalid";
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return "/";
  }
  if (url.origin !== base) return "/";
  // Returning to /login after signing in would show the form again.
  if (url.pathname === LOGIN_PATH || url.pathname.startsWith(`${LOGIN_PATH}/`)) return "/";
  // Normalizing dot segments can turn /.//host or /%2e//host into //host, which browsers read as another site.
  // Check the value actually returned, not just the input.
  const path = `${url.pathname}${url.search}${url.hash}`;
  return isSingleSlashPath(path) ? path : "/";
}

function isSingleSlashPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\");
}

/**
 * Build the /login link for a return path. The home page needs no parameter.
 */
export function loginHref(returnTo: string): string {
  const next = safeReturnPath(returnTo);
  return next === "/" ? LOGIN_PATH : `${LOGIN_PATH}?${new URLSearchParams({ next })}`;
}
