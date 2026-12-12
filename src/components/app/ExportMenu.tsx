import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronDown, Download, RefreshCw, type LucideIcon } from "@/lib/icons";

export interface ExportMenuItem {
  /** Visible text, for example "Export to Excel". */
  label: string;
  icon?: LucideIcon;
  /** The route's EXISTING handler. This component never builds a file itself. */
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * One compact "Export" control for a page header.
 * - 2 or more items: an outline "Export" button that opens a dropdown.
 * - 1 item: a single outline button with that item's label (a one-entry menu would be noise).
 * Handlers, toasts and error handling stay in the route; `busy` only shows a spinner and
 * disables the control while the route is working.
 */
export function ExportMenu({
  items,
  busy = false,
  label = "Export",
  disabled = false,
}: {
  items: ExportMenuItem[];
  busy?: boolean;
  /** Text of the trigger when there is more than one item. */
  label?: string;
  disabled?: boolean;
}): ReactNode {
  if (items.length === 0) return null;

  const spinner = <RefreshCw className="size-4 animate-spin" aria-hidden="true" />;

  const [item] = items;
  if (items.length === 1 && item) {
    const Icon = item.icon ?? Download;
    return (
      <Button
        variant="outline"
        size="sm"
        className="lf-export"
        onClick={item.onSelect}
        disabled={busy || disabled || Boolean(item.disabled)}
        aria-busy={busy || undefined}
      >
        {busy ? spinner : <Icon className="size-4" aria-hidden="true" />} {item.label}
      </Button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="lf-export"
          disabled={busy || disabled}
          aria-busy={busy || undefined}
        >
          {busy ? spinner : <Download className="size-4" aria-hidden="true" />} {label}
          <ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {items.map((entry) => {
          const Icon = entry.icon ?? Download;
          return (
            <DropdownMenuItem
              key={entry.label}
              disabled={Boolean(entry.disabled)}
              onSelect={entry.onSelect}
            >
              <Icon aria-hidden="true" /> {entry.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
