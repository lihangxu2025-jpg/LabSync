import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

// Supply the default browser title and description for routes under this layout.
export const metadata: Metadata = {
  title: "LabSync",
  description: "Laboratory resource and meeting coordination.",
};

/**
 * Wrap every App Router page in the shared English document and global styles.
 * The children prop contains the page selected by the current route.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 font-sans text-slate-900 antialiased">{children}</body>
    </html>
  );
}
