import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Render the shared card container adapted from the CourseHub shadcn/ui Card.
 * Accept standard div props and merge caller styles with the default card classes.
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
 */
export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-6", className)} {...props} />;
}
