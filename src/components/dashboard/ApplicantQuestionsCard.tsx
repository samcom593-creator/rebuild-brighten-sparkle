import { useQuery } from "@tanstack/react-query";
import { MessageCircleQuestion } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

// Owner Home: what applicants asked the /status assistant this week, and which questions
// still need a person (Sam, 2026-12-08). One small indexed read, cached 5 minutes.

type Row = {
  id: string;
  application_id: string;
  question: string;
  needs_human: boolean;
  created_at: string;
  applications: { first_name: string | null; state: string | null } | null;
};

// A widened string keeps the embedded select from tripping TS2589 in the generated types.
const COLUMNS: string = "id, application_id, question, needs_human, created_at, applications(first_name, state)";

export function ApplicantQuestionsCard() {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const q = useQuery({
    queryKey: ["owner-applicant-questions", since],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("applicant_questions")
        .select(COLUMNS)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });

  if (q.isError) return null;
  const rows = q.data ?? [];
  const human = rows.filter((r) => r.needs_human);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <MessageCircleQuestion className="h-4 w-4" /> Applicant questions, last 7 days
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {q.isLoading ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : (
          <>
            <p>
              <b>{rows.length}</b> asked · <b>{rows.length - human.length}</b> answered by the assistant ·{" "}
              <b className={human.length ? "text-red-600" : ""}>{human.length}</b> sent to a person
            </p>
            {human.slice(0, 5).map((r) => (
              <a
                key={r.id}
                href={`/status/${r.application_id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block rounded-md border px-3 py-2 hover:bg-muted"
              >
                <span className="font-medium">
                  {r.applications?.first_name ?? "Applicant"}
                  {r.applications?.state ? ` (${r.applications.state})` : ""}
                </span>
                : {r.question}
              </a>
            ))}
            {rows.length === 0 && <p className="text-muted-foreground">No questions yet this week.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
