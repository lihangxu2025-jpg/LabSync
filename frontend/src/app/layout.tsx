import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

// Supply the default browser title and description for routes under this layout.
// 为此布局下的页面提供默认的浏览器标题和页面描述。
export const metadata: Metadata = {
  title: "LabSync",
  description: "Laboratory resource and meeting coordination.",
};

/**
 * Wrap every App Router page in the shared English document and global styles.
 * The children prop contains the page selected by the current route.
 * 为所有 App Router 页面提供共用的英文 HTML 文档结构和全局样式。
 * children 属性包含当前路由对应的页面内容。
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 font-sans text-slate-900 antialiased">{children}</body>
    </html>
  );
}
