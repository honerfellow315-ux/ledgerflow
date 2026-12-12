import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  // Note: deliberately NOT `overflow-hidden` here — an ancestor with any
  // overflow other than `visible` becomes the containing block for any
  // `position: sticky` descendant (see TableWrap's floating scrollbar
  // below), which would trap it inside this panel instead of letting it
  // stick to the viewport. Rounded corners are clipped further down
  // instead (PanelHeader's own rounded-t-lg, TableWrap's rounded-b-lg).
  return (
    <section className={cn("panel min-w-0 max-w-full rounded-xl", className)}>{children}</section>
  );
}

export function PanelHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-t-xl border-b border-white/[0.07] bg-white/[0.03] px-4 py-2.5">
      <div className="min-w-0">
        <h2 className="break-words text-[13.5px] font-semibold text-foreground">{title}</h2>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  /** A button that does the obvious next thing (for example "Upload first timesheet"). */
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-44 flex-col items-center justify-center border-t border-dashed border-border px-6 py-12 text-center">
      <span className="lf-empty-orb mb-3 flex size-11 items-center justify-center rounded-full">
        <span className="size-2 rounded-full bg-primary/70" />
      </span>
      <p className="text-[13px] font-semibold text-foreground">{title}</p>
      {description ? (
        <p className="mt-1 max-w-sm text-xs text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * Wraps a table with horizontal scrolling and a second, "floating" scrollbar
 * pinned to the bottom of the viewport (via `sticky`) while the table is on
 * screen. Without this, a wide table's only scrollbar sits at the table's
 * natural bottom edge — once you've scrolled the page down past it, you'd
 * have to scroll back up just to pan sideways. The sticky bar stays reachable
 * the whole time the table is in view, and it's kept in sync (either side can
 * drive the scroll) with the real, top scroll container.
 */
export function TableWrap({ children }: { children: ReactNode }) {
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState(0);
  const [needsScroll, setNeedsScroll] = useState(false);
  // Which bar the user is currently driving. Only that bar copies its position to the other one;
  // the other bar's scroll events are ignored. Copying in both directions made the two bars
  // fight each other during momentum scrolling (stutter, or the table refusing to move).
  const driver = useRef<"top" | "bottom">("top");
  const driveTop = () => {
    driver.current = "top";
  };
  const driveBottom = () => {
    driver.current = "bottom";
  };

  useEffect(() => {
    const el = topRef.current;
    if (!el) return;

    const measure = () => {
      setScrollWidth(el.scrollWidth);
      setNeedsScroll(el.scrollWidth > el.clientWidth + 1);
    };

    // Measure at most once per frame, and not at all while the sidebar is sliding
    // (the shell sets data-animating); one measurement follows when it settles.
    let frame = 0;
    const schedule = () => {
      if (document.querySelector('.lf-shell[data-animating="true"]')) return;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };

    measure();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    window.addEventListener("resize", schedule);
    window.addEventListener("lf-sidebar-settled", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("lf-sidebar-settled", schedule);
    };
  }, [children]);

  const onTopScroll = () => {
    const top = topRef.current;
    const bottom = bottomRef.current;
    if (driver.current !== "top" || !top || !bottom) return;
    if (bottom.scrollLeft !== top.scrollLeft) bottom.scrollLeft = top.scrollLeft;
  };
  const onBottomScroll = () => {
    const top = topRef.current;
    const bottom = bottomRef.current;
    if (driver.current !== "bottom" || !top || !bottom) return;
    if (top.scrollLeft !== bottom.scrollLeft) top.scrollLeft = bottom.scrollLeft;
  };

  return (
    <div className="min-w-0 max-w-full w-full">
      <div
        ref={topRef}
        onScroll={onTopScroll}
        onPointerEnter={driveTop}
        onPointerDown={driveTop}
        onWheel={driveTop}
        onTouchStart={driveTop}
        className={cn(
          "w-full overflow-x-auto overscroll-x-contain",
          !needsScroll && "rounded-b-xl",
        )}
      >
        {children}
      </div>
      {needsScroll ? (
        <div
          ref={bottomRef}
          onScroll={onBottomScroll}
          onPointerEnter={driveBottom}
          onPointerDown={driveBottom}
          onWheel={driveBottom}
          onTouchStart={driveBottom}
          aria-hidden="true"
          className="sticky bottom-0 z-20 w-full overflow-x-auto overscroll-x-contain rounded-b-xl border-t border-border bg-background/90 [&::-webkit-scrollbar]:h-2.5"
        >
          <div style={{ width: scrollWidth, height: 1 }} />
        </div>
      ) : null}
    </div>
  );
}
