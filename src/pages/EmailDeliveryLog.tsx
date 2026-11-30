import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { PageRange } from "@/components/ui/page-range";
import { useListSearch } from "@/hooks/useListSearch";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Mail,
  Search,
  RefreshCw,
  RotateCcw,
  AlertCircle,
  CheckCircle2,
  Clock,
  XCircle,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { assertRecognitionSent } from "@/lib/recognitionQueue";

interface LogEntry {
  id: string;
  template: string;
  recipient_email: string;
  subject: string | null;
  status: string;
  error: string | null;
  retries: number | null;
  related_record_id: string | null;
  sent_at: string | null;
  created_at: string;
}

type LogStatus = "all" | "queued" | "sent" | "delivered" | "bounced" | "failed" | "unknown";
interface LogPage { rows: LogEntry[]; offset: number; total: number; stats: Record<Exclude<LogStatus, "all"> | "total", number>; templates: string[] }
const PAGE_SIZE = 50;
const STATUS_FILTERS = ["all", "sent", "delivered", "queued", "bounced", "failed", "unknown"] as const;

const STATUS_META: Record<string, { color: string; icon: any; label: string }> = {
  queued:    { color: "bg-muted/30 text-muted-foreground border-border",          icon: Clock,        label: "Queued" },
  sent:      { color: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30", icon: CheckCircle2, label: "Sent" },
  delivered: { color: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30", icon: CheckCircle2, label: "Delivered" },
  bounced:   { color: "bg-red-500/10 text-red-400 border-red-500/30",             icon: XCircle,      label: "Bounced" },
  failed:    { color: "bg-red-500/20 text-red-400 border-red-500/40",             icon: AlertCircle,  label: "Failed" },
  unknown:   { color: "bg-muted text-foreground border-border", icon: AlertCircle, label: "Receipt review needed" },
};

export default function EmailDeliveryLog() {
  const { isAdmin, user } = useAuth();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<LogStatus>("all");
  const [templateFilter, setTemplateFilter] = useState("");
  const [page, setPage] = useState(0);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const searchTerm = useListSearch(search);
  const { data: result, isLoading, isError, refetch } = useQuery({
    queryKey: ["email-delivery-log", user?.id, searchTerm, statusFilter, templateFilter, page],
    enabled: Boolean(user?.id && isAdmin) && searchTerm === search.trim(),
    queryFn: async (): Promise<LogPage> => {
      const { data, error } = await supabase.rpc("email_delivery_log_page" as never, {
        p_search: searchTerm, p_status: statusFilter,
        p_template: templateFilter.startsWith("template:") ? templateFilter.slice("template:".length) : null, p_page: page,
      } as never);
      if (error) throw error;
      const logPage = data as unknown as LogPage | null;
      if (!logPage || !Array.isArray(logPage.rows)) {
        throw new Error("The email delivery log returned an invalid page.");
      }
      return logPage;
    },
  });
  const loading = isLoading || searchTerm !== search.trim();
  const pageResult = !isError && !loading ? result : undefined;
  const stats = pageResult?.stats;
  const templateValue = templateFilter.startsWith("template:") ? templateFilter.slice("template:".length) : null;

  const retryEmail = async (entry: LogEntry) => {
    if (retryingId) return;
    if (entry.template !== "plaque" && entry.template !== "plaque_manager_notify") {
      toast.error("Retry only supported for plaque emails in this build");
      return;
    }
    if (!entry.related_record_id) {
      toast.error("Cannot retry — no related plaque record");
      return;
    }
    setRetryingId(entry.id);
    try {
      const { data: plaque, error: plaqueError } = await supabase
        .from("plaque_awards")
        .select("agent_id, milestone_type, amount, milestone_date")
        .eq("id", entry.related_record_id)
        .single();
      if (plaqueError || !plaque) throw new Error("The original recognition could not be loaded.");

      const { data, error } = await supabase.functions.invoke("send-plaque-recognition", {
        body: {
          agentId: (plaque as any).agent_id,
          milestoneType: (plaque as any).milestone_type,
          amount: (plaque as any).amount,
          date: (plaque as any).milestone_date,
          retryTarget: entry.template === "plaque_manager_notify" ? "manager" : "agent",
        },
      });
      if (error) throw error;
      assertRecognitionSent(data);
      toast.success("Recognition accepted by the email provider");
    } catch (e: any) {
      toast.error("Retry failed: " + (e.message || "unknown"));
    } finally {
      setRetryingId(null);
      void queryClient.invalidateQueries({ queryKey: ["email-delivery-log", user?.id] });
    }
  };

  if (!isAdmin) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-muted-foreground">Admin access required</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6 page-enter">
      <PageHeader
        accent="blue"
        eyebrow="Admin · Notifications"
        eyebrowIcon={<Mail className="h-3 w-3" />}
        title="Email Delivery Log"
        subtitle="Search recorded email deliveries by recipient, subject, template or error."
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              queryClient.invalidateQueries({ queryKey: ["email-delivery-log"] })
            }
          >
            <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
          </Button>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3" aria-label="Email status filters">
        {STATUS_FILTERS.map((status) => {
          const meta = status === "all" ? null : STATUS_META[status];
          const count = status === "all" ? stats?.total : stats?.[status];
          return (
            <button key={status} type="button" aria-pressed={statusFilter === status}
              onClick={() => { setStatusFilter(status); setPage(0); }}
              className={`p-3 rounded-lg border text-left ${meta?.color ?? "border-border bg-card"} ${statusFilter === status ? "ring-2 ring-primary" : ""}`}>
              <p className="text-[11px] uppercase opacity-70">{meta?.label ?? "Total"}</p>
              <p className="text-2xl font-bold">{count?.toLocaleString() ?? "…"}</p>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search email, subject, template, error..."
            value={search}
            aria-label="Search email delivery history"
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            className="pl-9"
          />
        </div>
        <Select value={templateFilter || "all-templates"} onValueChange={(value) => { setTemplateFilter(value); setPage(0); }}>
          <SelectTrigger aria-label="Filter email deliveries by template" className="w-[200px]">
            <SelectValue placeholder="Template" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all-templates">All templates</SelectItem>
            {(result?.templates ?? (templateValue ? [templateValue] : [])).map((t) => (
              <SelectItem key={t} value={`template:${t}`}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[...Array(6)].map((_, i) => (
            /* stable-key-allow:skeleton */
            <div key={i} className="h-16 rounded-lg bg-muted/20 animate-pulse" />
          ))}
        </div>
      ) : isError ? (
        <Card className="border-red-500/40">
          <CardContent className="p-8 text-center space-y-2" role="alert">
            <AlertCircle className="mx-auto h-6 w-6 text-red-400" />
            <p className="text-sm font-medium text-red-400">Delivery log feed is unavailable</p>
            <Button size="sm" variant="outline" onClick={() => void refetch()}>Retry</Button>
          </CardContent>
        </Card>
      ) : !pageResult?.rows.length ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            {stats?.total ? "No email logs match these filters." : "No email deliveries have been logged."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-1">
          <PageRange offset={pageResult.offset} shown={pageResult.rows.length} total={pageResult.total} label="matching deliveries"
            onPrevious={() => setPage(pageResult.offset / PAGE_SIZE - 1)} onNext={() => setPage(pageResult.offset / PAGE_SIZE + 1)} />
          {pageResult.rows.map((entry) => {
            const meta = STATUS_META[entry.status] || STATUS_META.unknown;
            const StatusIcon = meta.icon;
            return (
              <Card
                key={entry.id}
                className={
                  entry.status === "failed" || entry.status === "bounced"
                    ? "border-red-500/30"
                    : ""
                }
              >
                <CardContent className="p-3 flex items-center gap-3 flex-wrap">
                  <div className={`p-1.5 rounded-lg border ${meta.color}`}>
                    <StatusIcon className="h-4 w-4" />
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2 flex-wrap mb-0.5">
                      <Badge variant="outline" className={meta.color + " text-[11px]"}>
                        {meta.label}
                      </Badge>
                      <Badge variant="outline" className="text-[11px]">
                        {entry.template}
                      </Badge>
                      <span className="text-sm font-medium truncate">
                        {entry.recipient_email}
                      </span>
                      {(entry.retries ?? 0) > 0 && (
                        <Badge variant="outline" className="text-[11px]">
                          ×{entry.retries} retries
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {entry.subject || "(no subject)"}
                    </p>
                    {entry.error && (
                      <p className="text-[11px] text-red-400 truncate mt-0.5">
                        ⚠ {entry.error}
                      </p>
                    )}
                  </div>
                  <div className="text-right text-[11px] text-muted-foreground whitespace-nowrap">
                    {entry.sent_at ? (
                      <>Sent {formatDistanceToNow(new Date(entry.sent_at), { addSuffix: true })}</>
                    ) : (
                      <>
                        Queued{" "}
                        {formatDistanceToNow(new Date(entry.created_at), { addSuffix: true })}
                      </>
                    )}
                  </div>
                  {entry.status === "failed" &&
                    (entry.template === "plaque" || entry.template === "plaque_manager_notify") && entry.related_record_id && (
                      <Button size="sm" variant="outline" disabled={retryingId !== null} onClick={() => retryEmail(entry)}>
                        <RotateCcw className="h-3.5 w-3.5 mr-1" /> Retry
                      </Button>
                    )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
