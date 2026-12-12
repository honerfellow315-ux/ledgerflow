import * as React from "react";
import type { LucideIcon } from "@/lib/icons";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type IconActionTone = "edit" | "neutral" | "danger";

export interface IconActionProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  /** Used for `aria-label` and, unless `tooltip` is given, the tooltip text. */
  label: string;
  /** Lucide icon component, for example `Pencil`. */
  icon: LucideIcon;
  /** edit = soft teal glass, neutral = plain glass (copy, view, print), danger = red liquid glass. */
  tone?: IconActionTone;
  /** Override the tooltip text when it should differ from the aria-label. */
  tooltip?: string;
}

/**
 * One 28px round icon button for table rows (edit, copy, print, view, restore, delete).
 * Every instance has a tooltip, an aria-label and hover / focus-visible / active / disabled
 * states. The look lives in `.lf-iconact` (src/styles.css, screen only).
 */
const IconAction = React.forwardRef<HTMLButtonElement, IconActionProps>(
  ({ label, icon: Icon, tone = "neutral", tooltip, className, type = "button", ...props }, ref) => {
    const button = (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        data-tone={tone}
        className={cn("lf-iconact", className)}
        {...props}
      >
        <Icon aria-hidden="true" />
      </button>
    );

    // A disabled <button> swallows pointer events, so the tooltip needs a wrapper to hover.
    const trigger = props.disabled ? (
      <span className="lf-iconact-wrap" tabIndex={0}>
        {button}
      </span>
    ) : (
      button
    );

    return (
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="lf-tip">
          {tooltip ?? label}
        </TooltipContent>
      </Tooltip>
    );
  },
);
IconAction.displayName = "IconAction";

export { IconAction };
