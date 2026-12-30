import { useState } from "react";
import { EmailTypoHint } from "@/components/ui/email-typo-hint";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Shows the address once more right before Submit, editable in place.
 * About 1 in 10 applicants (Nov 24 to Dec 29, 2026) typed a wrong name at a real domain. No domain check
 * sees that, and every follow-up email was lost. The person who typed it is the only one who can catch it.
 */
export function EmailReadback({ value, error, onChange }: { value: string; error?: string; onChange: (next: string) => void }) {
  const [editing, setEditing] = useState(false);
  const open = editing || !!error;
  return (
    <div className="mt-8 rounded-lg border border-border bg-muted/40 p-4" data-testid="email-readback">
      {open ? (
        <div className="space-y-2">
          <Label htmlFor="emailReadback">Your email address</Label>
          <Input
            id="emailReadback"
            type="email"
            autoComplete="email"
            autoFocus={editing}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
            className="bg-input"
          />
          <EmailTypoHint value={value} onAccept={onChange} />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">We'll email your next steps to</p>
            <p className="break-all text-base font-semibold text-foreground">{value}</p>
          </div>
          <button
            type="button"
            aria-label="Change email address"
            onClick={() => setEditing(true)}
            className="min-h-11 shrink-0 px-2 text-sm font-semibold text-primary underline underline-offset-2"
          >
            Change
          </button>
        </div>
      )}
    </div>
  );
}
