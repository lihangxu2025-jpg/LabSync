/**
 * Helpers for sending people to /login and back to the page they came from.
 * 跳转到 /login 并在登录后回到原页面的工具函数。
 */

const LOGIN_PATH = "/login";
const MAX_RETURN_LENGTH = 2048;

/**
 * Accept only same-site paths such as /projects/x/calendar/results?weekStart=2026-11-16.
 * Anything else, including //host, absolute URLs, backslashes, and /login itself, falls back to the home page.
 * 只接受站内路径，例如 /projects/x/calendar/results?weekStart=2026-11-16。
 * 其他值（//host、绝对地址、反斜杠以及 /login 本身）一律回到首页。
 */
export function safeReturnPath(value: string | string[] | null | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || raw.length > MAX_RETURN_LENGTH) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  // Control characters could change how the browser reads the path.
  // 控制字符可能改变浏览器对路径的解析方式。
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
  // 登录后回到 /login 会再次显示表单。
  if (url.pathname === LOGIN_PATH || url.pathname.startsWith(`${LOGIN_PATH}/`)) return "/";
  // Normalizing dot segments can turn /.//host or /%2e//host into //host, which browsers read as another site.
  // Check the value actually returned, not just the input.
  // 规范化 . 和 .. 路径段后，/.//host 或 /%2e//host 会变成 //host，浏览器会把它当作其他站点。
  // 因此校验最终返回值，而不只校验输入。
  const path = `${url.pathname}${url.search}${url.hash}`;
  return isSingleSlashPath(path) ? path : "/";
}

function isSingleSlashPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\");
}

/**
 * Build the /login link for a return path. The home page needs no parameter.
 * 生成带返回路径的 /login 链接。返回首页时不附加参数。
 */
export function loginHref(returnTo: string): string {
  const next = safeReturnPath(returnTo);
  return next === "/" ? LOGIN_PATH : `${LOGIN_PATH}?${new URLSearchParams({ next })}`;
}
