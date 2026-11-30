import { Button } from "@/components/ui/button";

export function PublicLinkRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-sm space-y-4 text-center">
        <h1 className="text-xl font-bold">This link could not be checked</h1>
        <p role="alert" className="text-sm text-muted-foreground">
          Try the same link again.
        </p>
        <Button type="button" onClick={onRetry}>Retry link check</Button>
      </div>
    </main>
  );
}
