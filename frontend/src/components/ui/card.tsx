import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Render the shared card container adapted from the CourseHub shadcn/ui Card.
 * Accept standard div props and merge caller styles with the default card classes.
 * 渲染从 CourseHub 的 shadcn/ui Card 适配而来的共用卡片容器。
 * 接受标准 div 属性，并将调用方样式与默认卡片样式合并。
 */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "flex flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Render padded card content while forwarding div props such as aria-live.
 * 渲染带内边距的卡片内容区，并传递 aria-live 等 div 属性。
 */
export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-6", className)} {...props} />;
}
