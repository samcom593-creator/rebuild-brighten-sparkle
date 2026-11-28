import { Button } from "@/components/ui/button";

interface PageRangeProps {
  offset: number;
  shown: number;
  total: number;
  label: string;
  onPrevious: () => void;
  onNext: () => void;
}

export function PageRange({ offset, shown, total, label, onPrevious, onNext }: PageRangeProps) {
  return (
    <nav aria-label={`Pages for ${label}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {shown > 0
          ? `Showing ${(offset + 1).toLocaleString()}–${(offset + shown).toLocaleString()} of ${total.toLocaleString()} ${label}`
          : `${total.toLocaleString()} ${label}`}
      </p>
      {(offset > 0 || offset + shown < total) && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={onPrevious}>Previous</Button>
          <Button variant="outline" size="sm" disabled={offset + shown >= total} onClick={onNext}>Next</Button>
        </div>
      )}
    </nav>
  );
}
