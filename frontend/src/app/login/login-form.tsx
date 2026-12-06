"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Card, CardContent } from "@/components/ui/card";

const field = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base read-only:bg-slate-100";
// Match the password limits in LabSync's Better Auth configuration.
const minPasswordLength = 8;
const maxPasswordLength = 128;
const emailFormatError = "Enter a complete email address, such as name@example.com.";

type AuthFailure = { code?: string; message?: string };
type FormError = { message: string; field?: "email" };

/**
 * Turn a failed sign-in response into a message the person can act on.
 */
function signInFailureMessage(status: number, code: string | undefined): string {
  if (status === 401 || code === "INVALID_EMAIL_OR_PASSWORD") return "Incorrect email or password. Check them and try again.";
  if (status === 400) return "Enter a valid email address and password.";
  if (status === 403) {
    return "This address cannot sign in. Open LabSync at the address it was set up for, such as http://localhost:3000.";
  }
  if (status === 429) return "Too many sign-in attempts. Wait a minute and try again.";
  return "LabSync could not sign you in right now. Check that the server is running and try again.";
}

function signUpError(status: number, body: AuthFailure | null): FormError {
  const code = body?.code;
  if (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    return { message: "An account already uses this email. Sign in or use another email.", field: "email" };
  }
  // Better Auth can reject the email during request validation, before its signup handler runs.
  const invalidEmail = code === "VALIDATION_ERROR" && typeof body?.message === "string" && body.message.startsWith("[body.email]");
  if (code === "INVALID_EMAIL" || invalidEmail) {
    return { message: emailFormatError, field: "email" };
  }
  if (code === "VALIDATION_ERROR") return { message: "Check your name, email and password and try again." };
  if (code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG") {
    return { message: `Use a password between ${minPasswordLength} and ${maxPasswordLength} characters.` };
  }
  if (status === 403) {
    return { message: "Open LabSync at the address it was set up for, such as http://localhost:3000, to create an account." };
  }
  if (status === 429) return { message: "Too many account creation attempts. Wait a minute and try again." };
  return { message: "LabSync could not create your account right now. Check that the server is running and try again." };
}

/**
 * Sign in or create an account through Better Auth's email and password routes.
 * The server sets the session cookie; the page then loads returnTo with that cookie.
 */
export default function LoginForm({ returnTo }: { returnTo: string }) {
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  // A ref blocks a second submit before React re-renders the disabled button.
  const submitting = useRef(false);
  // The server-rendered form can be visible before this component hydrates. Until then the submit
  // button stays disabled, which also blocks pressing Enter, so the browser never submits natively.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  const submitLabel = creatingAccount ? "Create account" : "Sign in";
  const pendingLabel = creatingAccount ? "Creating account…" : "Signing in…";

  function switchMode() {
    if (submitting.current) return;
    setCreatingAccount(!creatingAccount);
    setPassword("");
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const name = nameInput.current?.value.trim();
    if (creatingAccount && !name) {
      setError({ message: "Enter your name." });
      nameInput.current?.focus();
      return;
    }

    const trimmedEmail = email.trim();
    // The browser accepts addresses such as name@email. Better Auth requires a domain suffix.
    if (creatingAccount && !trimmedEmail.slice(trimmedEmail.lastIndexOf("@") + 1).includes(".")) {
      setError({ message: emailFormatError, field: "email" });
      emailInput.current?.focus();
      return;
    }

    submitting.current = true;
    setPending(true);
    setError(null);

    let failure: FormError;
    try {
      const endpoint = creatingAccount ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
      const credentials = { email: trimmedEmail, password };
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(creatingAccount ? { ...credentials, name } : credentials),
      });
      if (response.ok) {
        // Load the next page in full so it starts from the new session, and keep /login out of history.
        window.location.replace(returnTo);
        return;
      }
      const body = (await response.json().catch(() => null)) as AuthFailure | null;
      failure = creatingAccount
        ? signUpError(response.status, body)
        : { message: signInFailureMessage(response.status, body?.code) };
    } catch {
      failure = { message: "Could not reach LabSync. Check your connection and that the server is running, then try again." };
    }

    submitting.current = false;
    setPending(false);
    setError(failure);
    // Keep the password when correcting an email error or trying another address.
    if (failure.field === "email") {
      emailInput.current?.focus();
    } else {
      setPassword("");
      passwordInput.current?.focus();
    }
  }

  return (
    <>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight">
        {creatingAccount ? "Create a LabSync account" : "Sign in to LabSync"}
      </h1>
      <p className="mt-2 text-slate-600">
        {creatingAccount
          ? "You’ll need a project membership to access project resources and calendars."
          : "Use the email and password for your LabSync account."}
      </p>
      <p className="mt-4 text-sm text-slate-600">
        {creatingAccount ? "Already have an account?" : "New to LabSync?"}{" "}
        <button type="button" onClick={switchMode} disabled={!hydrated || pending}
          className="rounded-sm font-medium text-slate-900 underline underline-offset-2 disabled:opacity-60">
          {creatingAccount ? "Sign in" : "Create an account"}
        </button>
      </p>

      <Card className="mt-8 border-slate-200">
        <CardContent>
          {/* method="post" keeps credentials out of the URL even if a native submit ever happens. */}
          <form method="post" onSubmit={handleSubmit} className="space-y-4" aria-describedby={error ? "login-error" : undefined}>
            {creatingAccount && (
              <div className="space-y-1">
                <label htmlFor="signup-name" className="block text-sm font-medium">Name</label>
                <input id="signup-name" name="name" type="text" autoComplete="name" required
                  readOnly={pending} ref={nameInput} className={field} />
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor="login-email" className="block text-sm font-medium">Email</label>
              <input id="login-email" name="email" type="email" autoComplete="username" inputMode="email"
                autoCapitalize="none" spellCheck={false} required readOnly={pending} ref={emailInput} value={email}
                aria-invalid={error?.field === "email" || undefined}
                aria-describedby={error?.field === "email" ? "login-error" : undefined}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error?.field === "email") setError(null);
                }} className={field} />
              {error?.field === "email" && <p id="login-error" role="alert" className="text-sm text-red-700">{error.message}</p>}
            </div>
            <div className="space-y-1">
              <label htmlFor="login-password" className="block text-sm font-medium">Password</label>
              <input id="login-password" name="password" type="password" required
                autoComplete={creatingAccount ? "new-password" : "current-password"}
                minLength={creatingAccount ? minPasswordLength : undefined}
                maxLength={creatingAccount ? maxPasswordLength : undefined}
                aria-describedby={creatingAccount ? "signup-password-hint" : undefined}
                readOnly={pending} ref={passwordInput} value={password}
                onChange={(event) => setPassword(event.target.value)} className={field} />
              {creatingAccount && (
                <p id="signup-password-hint" className="text-sm text-slate-600">
                  {minPasswordLength}–{maxPasswordLength} characters
                </p>
              )}
            </div>
            {error && !error.field && <p id="login-error" role="alert" className="text-sm text-red-700">{error.message}</p>}
            <button type="submit" disabled={!hydrated || pending} aria-disabled={!hydrated || pending}
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60">
              {pending ? pendingLabel : submitLabel}
            </button>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
