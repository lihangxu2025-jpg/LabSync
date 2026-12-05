"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { loginHref } from "@/lib/auth-navigation";
import { cn } from "@/lib/utils";

/**
 * Link to /login that returns to the current page, keeping its query string (weekStart, filters).
 * Next.js keeps useSearchParams in sync with history.replaceState, so a week changed in place is kept too.
 */
export default function SignInLink({ className }: { className?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const href = loginHref(query ? `${pathname}?${query}` : pathname);

  return (
    <Link
      href={href}
      className={cn(
        "inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700",
        className,
      )}
    >
      Sign in
    </Link>
  );
}
