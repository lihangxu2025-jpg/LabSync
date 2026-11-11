import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Build a class string from conditional values and resolve Tailwind conflicts.
 * Later inputs can override earlier utilities when they belong to the same group.
 *
 * @param inputs Class strings, conditional objects, and nested arrays accepted by clsx.
 * @returns A class string suitable for a React className prop.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
