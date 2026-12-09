/**
 * Fine print folded behind one line (Sam, 2026-12-08: "cut the paragraphs... make everything look aesthetic").
 * The disclosure text stays on the page and in the accessibility tree, one tap away, so the numbers keep
 * their basis without a wall of grey text under every board.
 */
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export function FinePrint({ children, label = "How this is counted", className }: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <details className={cn("galaxy-fine-print", className)}>
      <summary>
        <span>{label}</span>
        <ChevronDown className="galaxy-fine-print__chevron" aria-hidden="true" />
      </summary>
      <div className="galaxy-fine-print__body">{children}</div>
    </details>
  );
}
