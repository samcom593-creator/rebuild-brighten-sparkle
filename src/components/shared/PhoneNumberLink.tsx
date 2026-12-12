import type { MouseEventHandler } from "react";
import { contactLinkProps, formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { cn } from "@/lib/utils";

/** The visible number is the call target. Unavailable numbers stay readable. */
export function PhoneNumberLink({ phone, name, disabled = false, onClick, className }: {
  phone: string | null | undefined;
  name?: string;
  disabled?: boolean;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  className?: string;
}) {
  const label = formatPhoneDisplay(phone) || "No phone on file";
  const href = disabled ? null : phoneHref(phone);
  const classes = cn("inline-flex min-h-11 max-w-full items-center break-words text-sm tabular-nums", className);
  if (!href) return <span className={cn(classes, "text-muted-foreground")}>{label}</span>;
  return (
    <a href={href} {...contactLinkProps(href)}
      aria-label={name ? `Call ${name} at ${label}` : `Call ${label}`}
      className={cn(classes, "font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]")}
      onClick={(event) => { event.stopPropagation(); onClick?.(event); }}
      onKeyDown={(event) => event.stopPropagation()}
    >{label}</a>
  );
}
