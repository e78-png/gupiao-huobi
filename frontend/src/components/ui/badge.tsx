import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

/** shadcn/ui 風格徽章（手寫進 repo，MIT）：單一圓角等級 4px，不用藥丸 */
const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-key border px-2 py-0.5 text-[11px] font-medium leading-5",
  {
    variants: {
      variant: {
        muted: "border-transparent bg-ink-800 text-fg-3",
        outline: "border-line-strong text-fg-2",
        accent: "border-transparent bg-accent-soft text-accent",
        up: "border-transparent bg-up/15 text-up",
        down: "border-transparent bg-down/15 text-down",
      },
    },
    defaultVariants: {
      variant: "muted",
    },
  },
);

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>;

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
