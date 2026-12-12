import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The filter row of a list page, placed directly inside a `Panel` under its `PanelHeader`.
 * `lf-filterbar` (src/styles.css) gives the approved behaviour: one line when it fits, every
 * wrapped line filled edge to edge, a wider search box, buttons (Clear...) at their natural
 * size, and on phones the search on its own line then two controls per line.
 *
 * Children go directly inside: the search (`<div className="relative"><Search/><Input/></div>`),
 * selects, date inputs and a Clear button. Wrapping them in another element breaks the layout.
 */
export function FilterBar({
  children,
  className,
  inline = false,
}: {
  children: ReactNode;
  className?: string;
  /** Use inside a `PanelHeader` `actions` slot: same layout, but no row border or padding. */
  inline?: boolean;
}) {
  return (
    <div
      className={cn(
        "lf-filterbar flex flex-wrap items-center gap-2",
        !inline && "border-b border-border px-4 py-2.5",
        className,
      )}
    >
      {children}
    </div>
  );
}
