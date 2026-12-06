import type { Metadata } from "next";
import Link from "next/link";
import { safeReturnPath } from "@/lib/auth-navigation";
import LoginForm from "./login-form";

export const metadata: Metadata = { title: "Sign in · LabSync" };

/**
 * Sign-in and registration share one validated return path. Invalid destinations fall back to home.
 */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  const returnTo = safeReturnPath(next);

  return (
    <main className="mx-auto max-w-md px-6 py-12 sm:py-20">
      <Link href="/" className="text-sm text-slate-600 hover:underline">Back to home</Link>
      <LoginForm returnTo={returnTo} />
    </main>
  );
}
