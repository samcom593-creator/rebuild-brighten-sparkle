import { Button } from "@/components/ui/button";

interface PageRangeProps {
  offset: number;
  shown: number;
  total: number;
  label: string;
  pending?: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

export function PageRange({ offset, shown, total, label, pending, onPrevious, onNext }: PageRangeProps) {
  return (
    <nav aria-label={`Pages for ${label}`} aria-busy={pending} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {pending ? "Loading page…" : shown > 0
          ? `Showing ${(offset + 1).toLocaleString()}–${(offset + shown).toLocaleString()} of ${total.toLocaleString()} ${label}`
          : `${total.toLocaleString()} ${label}`}
      </p>
      {(offset > 0 || offset + shown < total) && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="h-11" disabled={pending || offset === 0} onClick={onPrevious}>Previous</Button>
          <Button variant="outline" size="sm" className="h-11" disabled={pending || offset + shown >= total} onClick={onNext}>Next</Button>
        </div>
      )}
    </nav>
  );
}
