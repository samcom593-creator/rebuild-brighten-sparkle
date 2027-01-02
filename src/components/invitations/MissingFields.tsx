import type { MissingField } from "@/lib/inviteFormMissing";

/** Names what is left on an invite form. Shown once the person has pressed the button; empties as they fill it in. */
export function MissingFields({ fields }: { fields: MissingField[] }) {
  if (!fields.length) return null;
  return (
    <div role="alert" data-testid="invite-missing" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-foreground">
      <p className="font-medium">Still needed:</p>
      <ul className="mt-1 list-disc pl-5">
        {fields.map(field => <li key={field.key}>{field.label.charAt(0).toUpperCase() + field.label.slice(1)}</li>)}
      </ul>
    </div>
  );
}
