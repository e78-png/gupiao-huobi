import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/* 專案自訂字級（index.css 的 --text-*）：告訴 tailwind-merge 這些是字級而不是顏色，
   否則 cn("text-label", "text-fg-2") 會被當成兩個顏色而把字級吃掉。 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["label", "body", "secondary", "title", "display", "display-sm"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
