import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "lf-btn inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-[13px] font-semibold cursor-pointer transition-[background-color,border-color,color,box-shadow,transform] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/35 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "lf-btn-default border border-primary bg-primary text-primary-foreground shadow-xs hover:bg-primary-emphasis",
        destructive:
          "lf-btn-destructive border border-destructive bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90",
        outline:
          "lf-btn-outline border border-input bg-surface shadow-xs hover:border-primary/40 hover:bg-accent hover:text-accent-foreground",
        secondary:
          "lf-btn-secondary border border-border bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80",
        ghost: "lf-btn-ghost hover:bg-accent hover:text-accent-foreground",
        link: "lf-btn-link text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-(--lf-h-form) px-3.5 py-2",
        sm: "h-(--lf-h-toolbar) rounded-md px-3 text-xs",
        lg: "h-10 rounded-md px-5",
        icon: "size-(--lf-h-toolbar)",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
