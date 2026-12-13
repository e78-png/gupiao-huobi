import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "../../lib/utils";

/** shadcn/ui 風格分頁（MIT）：控制項圓角 8px、內層 6px，外 − 內距 = 4 */
export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn("inline-flex items-center gap-2 rounded-control bg-ink-800 p-1", className)}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "t-fast rounded-[6px] px-3 py-1 text-label font-medium text-fg-3",
        "hover:text-fg-2",
        "data-[state=active]:bg-ink-900 data-[state=active]:text-accent",
        "data-[state=active]:shadow-[inset_0_0_0_1px_rgba(238,240,245,0.08)]",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn("mt-4 focus-visible:outline-none", className)}
      {...props}
    />
  );
}
