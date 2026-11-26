import type { Metadata } from "next";
import Link from "next/link";
import { safeReturnPath } from "@/lib/auth-navigation";
import LoginForm from "./login-form";

export const metadata: Metadata = { title: "Sign in · LabSync" };

/**
 * Sign-in page. ?next= names the in-site page to return to after signing in; invalid values return home.
 * 登录页。?next= 指定登录后返回的站内页面，非法值回到首页。
 */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  const returnTo = safeReturnPath(next);

  return (
    <main className="mx-auto max-w-md px-6 py-12 sm:py-20">
      <Link href="/" className="text-sm text-slate-600 hover:underline">Back to home</Link>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight">Sign in to LabSync</h1>
      <p className="mt-2 text-slate-600">Use the email and password for your LabSync account.</p>
      <LoginForm returnTo={returnTo} />
    </main>
  );
}
