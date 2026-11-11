import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Build a class string from conditional values and resolve Tailwind conflicts.
 * Later inputs can override earlier utilities when they belong to the same group.
 * 根据条件值拼接类名，并处理 Tailwind 工具类之间的冲突。
 * 同一工具类分组中，后面的输入可以覆盖前面的输入。
 *
 * @param inputs Class strings, conditional objects, and nested arrays accepted by clsx.
 *   clsx 支持的类名字符串、条件对象和嵌套数组。
 * @returns A class string suitable for a React className prop.
 *   可直接传给 React className 属性的类名字符串。
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
