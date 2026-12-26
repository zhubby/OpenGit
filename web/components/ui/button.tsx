/**
 * [INPUT]: 按钮或子元素、交互属性和变体。
 * [OUTPUT]: 支持键盘焦点、禁用态、链接样式和原生按钮 ref 的终端按钮。
 * [POS]: 使用 shadcn/ui 变体和 Radix 链接插槽，原生按钮交由 PxlKit 渲染。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { PixelButton } from "@pxlkit/ui-kit";
import { forwardRef, type ComponentProps } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "og-button pxl-corner-sm inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-70 [&_svg]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-[#bbffbf]",
        outline: "border border-border bg-card text-foreground hover:border-primary hover:text-primary",
        ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
        destructive: "border border-destructive text-destructive",
      },
      size: { default: "h-10 px-4", sm: "h-9 px-3", icon: "size-10" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export const Button = forwardRef<HTMLButtonElement, ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }>(
  function Button({ className, variant, size, asChild = false, type, ...props }, ref) {
    const classes = cn(buttonVariants({ variant, size }), className);
    if (asChild) return <Slot ref={ref} data-slot="button" className={classes} {...props} />;
    const style = variant === "outline" || variant === "ghost" ? variant : "solid";
    return <PixelButton ref={ref} data-slot="button" type={type ?? "button"} className={classes}
      variant={style} size={size === "sm" ? "sm" : "md"} {...props} />;
  },
);
Button.displayName = "Button";
