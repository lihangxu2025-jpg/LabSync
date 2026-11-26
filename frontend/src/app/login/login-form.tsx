"use client";

import { useRef, useState, type FormEvent } from "react";
import { Card, CardContent } from "@/components/ui/card";

const field = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base read-only:bg-slate-100";

/**
 * Turn a failed sign-in response into a message the person can act on.
 * 将登录失败的响应转换为用户能据此操作的提示。
 */
function failureMessage(status: number, code: string | undefined): string {
  if (status === 401 || code === "INVALID_EMAIL_OR_PASSWORD") return "Incorrect email or password. Check them and try again.";
  if (status === 400) return "Enter a valid email address and password.";
  if (status === 403) {
    return "This address cannot sign in. Open LabSync at the address it was set up for, such as http://localhost:3000.";
  }
  if (status === 429) return "Too many sign-in attempts. Wait a minute and try again.";
  return "LabSync could not sign you in right now. Check that the server is running and try again.";
}

/**
 * Email and password form posting to Better Auth's existing sign-in route.
 * The server sets the session cookie; the page then loads returnTo with that cookie.
 * 邮箱密码表单，提交到 Better Auth 现有的登录接口。
 * 服务端设置会话 Cookie，随后页面带着该 Cookie 打开 returnTo。
 */
export default function LoginForm({ returnTo }: { returnTo: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const passwordInput = useRef<HTMLInputElement>(null);
  // A ref blocks a second submit before React re-renders the disabled button.
  // 用 ref 拦截 React 还未重新渲染禁用按钮时的第二次提交。
  const submitting = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError("");

    let message: string;
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (response.ok) {
        // Load the next page in full so it starts from the new session, and keep /login out of history.
        // 整页加载下一个页面，使其从新会话开始，并且不在历史记录中保留 /login。
        window.location.replace(returnTo);
        return;
      }
      const body = (await response.json().catch(() => null)) as { code?: string } | null;
      message = failureMessage(response.status, body?.code);
    } catch {
      message = "Could not reach LabSync. Check your connection and that the server is running, then try again.";
    }

    // Keep the email, clear the password, and return focus to it for the retry.
    // 保留邮箱，清空密码，并把焦点放回密码框以便重试。
    submitting.current = false;
    setPending(false);
    setPassword("");
    setError(message);
    passwordInput.current?.focus();
  }

  return (
    <Card className="mt-8 border-slate-200">
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4" aria-describedby={error ? "login-error" : undefined}>
          <div className="space-y-1">
            <label htmlFor="login-email" className="block text-sm font-medium">Email</label>
            <input id="login-email" name="email" type="email" autoComplete="username" inputMode="email"
              autoCapitalize="none" spellCheck={false} required readOnly={pending} value={email}
              onChange={(event) => setEmail(event.target.value)} className={field} />
          </div>
          <div className="space-y-1">
            <label htmlFor="login-password" className="block text-sm font-medium">Password</label>
            <input id="login-password" name="password" type="password" autoComplete="current-password" required
              readOnly={pending} ref={passwordInput} value={password}
              onChange={(event) => setPassword(event.target.value)} className={field} />
          </div>
          {error && <p id="login-error" role="alert" className="text-sm text-red-700">{error}</p>}
          <button type="submit" disabled={pending} aria-disabled={pending}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60">
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </CardContent>
    </Card>
  );
}
