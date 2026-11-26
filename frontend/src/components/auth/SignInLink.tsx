"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { loginHref } from "@/lib/auth-navigation";
import { cn } from "@/lib/utils";

/**
 * Link to /login that returns to the current page, keeping its query string (weekStart, filters).
 * Next.js keeps useSearchParams in sync with history.replaceState, so a week changed in place is kept too.
 * 指向 /login 的链接，登录后回到当前页面并保留查询参数（weekStart、筛选条件）。
 * Next.js 会把 history.replaceState 同步到 useSearchParams，因此页面内切换的周次也会保留。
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
