import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// The only radix consumers on /apply (PL-WIB-APPLY-RADIX, 2026-10-06).
// Apply.tsx loads this module lazily so the 163 KB vendor-radix chunk is
// fetched after step 1's heading paints, not in front of it. Keep every
// @radix-ui import on the apply flow behind this file; ApplyFieldFallbacks
// in Apply.tsx renders same-size placeholders while it loads.

export interface ApplySelectOption {
  value: string;
  label: ReactNode;
}

export interface ApplySelectProps {
  value: string | undefined;
  onValueChange: (value: string) => void;
  placeholder: string;
  options: readonly ApplySelectOption[];
  id?: string;
  ariaLabel?: string;
}

export function ApplySelect({ value, onValueChange, placeholder, options, id, ariaLabel }: ApplySelectProps) {
  // Inside a form, Radix mirrors the value into a hidden native select, which can fire an
  // empty change before its options exist and blank a saved answer. Seen in jsdom; Chrome and
  // WebKit kept the answer on 2026-12-17. No option here is ever "", so "" is never a choice.
  const keepAnswer = (next: string) => {
    if (next) onValueChange(next);
  };
  return (
    <Select value={value} onValueChange={keepAnswer}>
      <SelectTrigger id={id} aria-label={ariaLabel} className="bg-input">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export { Checkbox as ApplyCheckbox };
