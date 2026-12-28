import { useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  Phone, Mail, Instagram, MapPin, FileText,
  Building2, GraduationCap, Calendar, CheckCircle, Pencil, X, Loader2,
  KeyRound, Send, RefreshCw, UserPlus, Quote,
} from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { contactLinkProps, phoneHref } from "@/lib/phone";
import { logLeadActivity } from "@/lib/logLeadActivity";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { LicensingDelegateSection } from "./LicensingDelegateSection";
import { CallTranscriptsSection } from "./CallTranscriptsSection";
import { LeadInsightsPanel } from "@/components/crm/LeadInsightsPanel";
import { CandidateGoalsNotesPanel } from "@/components/dashboard/CandidateGoalsNotesPanel";
import { VerifyLicenseAction } from "@/components/recruiting/VerifyLicenseAction";

interface ApplicationDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId?: string;
  agentId?: string;
  onRefresh?: () => void;
}

const LICENSE_PROGRESS_LABELS: Record<string, string> = {
  unlicensed: "Unlicensed",
  course_purchased: "Course Purchased",
  finished_course: "Finished Course",
  test_scheduled: "Test Scheduled",
  passed_test: "Passed Test",
  waiting_fingerprints: "Applied, Needs Fingerprints",
  fingerprints_done: "Fingerprints Done",
  waiting_on_license: "Waiting on License",
  licensed: "Licensed",
};

const LICENSE_PROGRESS_OPTIONS = Object.entries(LICENSE_PROGRESS_LABELS);

interface EditForm {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  city: string;
  state: string;
  instagram_handle: string;
  referral_source: string;
  license_progress: string;
  test_scheduled_date: string;
  notes: string;
  carrier: string;
  nipr_number: string;
}

function initForm(app: any): EditForm {
  return {
    first_name: app?.first_name || "",
    last_name: app?.last_name || "",
    email: app?.email || "",
    phone: app?.phone || "",
    city: app?.city || "",
    state: app?.state || "",
    instagram_handle: app?.instagram_handle || "",
    referral_source: app?.referral_source || "",
    license_progress: app?.license_progress || "unlicensed",
    test_scheduled_date: app?.test_scheduled_date || "",
    notes: app?.notes || "",
    carrier: app?.carrier || "",
    nipr_number: app?.nipr_number || "",
  };
}

export function ApplicationDetailSheet({
  open,
  onOpenChange,
  applicationId,
  agentId,
  onRefresh,
}: ApplicationDetailSheetProps) {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editingRecordId = useRef<string | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(initForm(null));

  // Account management state
  const [acctNewEmail, setAcctNewEmail] = useState("");
  const [acctNewPassword, setAcctNewPassword] = useState("");
  const [acctUpdatingEmail, setAcctUpdatingEmail] = useState(false);
  const [acctResettingPw, setAcctResettingPw] = useState(false);
  const [acctSendingLogin, setAcctSendingLogin] = useState(false);
  const [acctSendingToMgr, setAcctSendingToMgr] = useState(false);

  const { data: application, isLoading, isError, refetch } = useQuery({
    queryKey: ["application-detail", applicationId, agentId],
    queryFn: async () => {
      let query = supabase.from("applications").select("*");
      if (applicationId) query = query.eq("id", applicationId);
      else if (agentId) query = query.eq("assigned_agent_id", agentId);
      const { data, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: open && !!(applicationId || agentId),
    staleTime: 30_000,
  });

  const app = application;
  const linkedAgentId = app?.assigned_agent_id;

  // Fetch agent record for account management
  const { data: linkedAgent } = useQuery({
    queryKey: ["linked-agent-for-acct", linkedAgentId],
    queryFn: async () => {
      const { data } = await supabase
        .from("agents")
        .select("id, user_id, profile_id, invited_by_manager_id, portal_password_set")
        .eq("id", linkedAgentId!)
        .maybeSingle();
      if (!data) return null;
      // Also get the profile email
      let profileEmail = "";
      if (data.user_id) {
        const { data: p } = await supabase.from("profiles").select("email").eq("user_id", data.user_id).maybeSingle();
        profileEmail = p?.email || "";
      } else if (data.profile_id) {
        const { data: p } = await supabase.from("profiles").select("email").eq("id", data.profile_id).maybeSingle();
        profileEmail = p?.email || "";
      }
      return { ...data, profileEmail };
    },
    enabled: open && isAdmin && !!linkedAgentId,
    staleTime: 30_000,
  });

  useEffect(() => {
    const changedPerson = editingRecordId.current !== (app?.id ?? null);
    if (changedPerson || !open || !isEditing) {
      setEditForm(initForm(app));
      if (changedPerson || !open) {
        setIsEditing(false);
        setConfirmDiscard(false);
        setAcctNewEmail("");
        setAcctNewPassword("");
      }
      editingRecordId.current = app?.id ?? null;
    }
  }, [app, open, isEditing]);

  const requestOpenChange = (nextOpen: boolean) => {
    if (savingEdit) return;
    if (!nextOpen && isEditing && JSON.stringify(editForm) !== JSON.stringify(initForm(app))) {
      setConfirmDiscard(true);
      return;
    }
    onOpenChange(nextOpen);
  };

  const handleCancel = () => {
    setEditForm(initForm(app));
    setIsEditing(false);
    setConfirmDiscard(false);
  };

  const handleSave = async () => {
    if (!app || savingEdit) return;
    setSavingEdit(true);
    setConfirmDiscard(false);
    try {
      const { data: updated, error } = await supabase
        .from("applications")
        .update({
          first_name: editForm.first_name.trim(),
          last_name: editForm.last_name.trim(),
          email: editForm.email.trim(),
          phone: editForm.phone.trim() || null,
          city: editForm.city.trim() || null,
          state: editForm.state.trim() || null,
          instagram_handle: editForm.instagram_handle.trim() || null,
          referral_source: editForm.referral_source.trim() || null,
          license_progress: (editForm.license_progress || null) as any,
          test_scheduled_date: editForm.test_scheduled_date || null,
          notes: editForm.notes.trim() || null,
          carrier: editForm.carrier.trim() || null,
          nipr_number: editForm.nipr_number.trim() || null,
        })
        .eq("id", app.id)
        .select("*")
        .single();

      if (error) throw error;
      if (!updated) throw new Error("The application was not saved. Please retry.");
      queryClient.setQueryData(["application-detail", applicationId, agentId], updated);
      setIsEditing(false);
      setConfirmDiscard(false);
      toast("Lead info updated");
      logLeadActivity({ leadId: app.id, type: "note_added", title: "Lead info updated" });
      queryClient.invalidateQueries({ queryKey: ["application-detail", applicationId, agentId] });
      onRefresh?.();
    } catch (error) {
      toast.error("Could not save changes", { description: error instanceof Error ? error.message : "Your edits are still here. Please try again." });
    } finally {
      setSavingEdit(false);
    }
  };

  const setField = (key: keyof EditForm, value: string) =>
    setEditForm((prev) => ({ ...prev, [key]: value }));

  const acctBusy = acctUpdatingEmail || acctResettingPw || acctSendingLogin || acctSendingToMgr;

  const handleAcctUpdateEmail = async () => {
    if (!acctNewEmail.trim() || !acctNewEmail.includes("@") || !linkedAgent?.user_id) return;
    setAcctUpdatingEmail(true);
    try {
      const { data, error } = await supabase.functions.invoke("update-user-email", {
        body: { newEmail: acctNewEmail.trim(), targetUserId: linkedAgent.user_id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast("Email updated ✅", { description: `Email changed to ${acctNewEmail.trim()}.` });
      setAcctNewEmail("");
      queryClient.invalidateQueries({ queryKey: ["linked-agent-for-acct"] });
    } catch (err: any) {
      toast.error("Email update failed", { description: err.message });
    } finally {
      setAcctUpdatingEmail(false);
    }
  };

  const handleAcctResetPassword = async () => {
    if (!acctNewPassword.trim() || acctNewPassword.length < 6 || !linkedAgent?.user_id) return;
    setAcctResettingPw(true);
    try {
      const { data, error } = await supabase.functions.invoke("reset-agent-password", {
        body: { targetUserId: linkedAgent.user_id, newPassword: acctNewPassword.trim() },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast("Password reset ✅", { description: "New password set for this agent." });
      setAcctNewPassword("");
    } catch (err: any) {
      toast.error("Password reset failed", { description: err.message });
    } finally {
      setAcctResettingPw(false);
    }
  };

  const handleAcctSendLogin = async () => {
    if (!linkedAgent?.id) return;
    setAcctSendingLogin(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-agent-portal-login", {
        body: { agentId: linkedAgent.id },
      });
      if (error) throw error;
      toast("Login sent ✅", { description: "Portal login email sent to agent." });
    } catch (err: any) {
      toast.error("Send failed", { description: err.message });
    } finally {
      setAcctSendingLogin(false);
    }
  };

  const handleAcctSendToManager = async () => {
    if (!linkedAgent?.id) return;
    setAcctSendingToMgr(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-login-to-manager", {
        body: { agentId: linkedAgent.id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast("Link sent to manager ✅", { description: data?.message || "Login link forwarded to manager." });
    } catch (err: any) {
      toast.error("Send failed", { description: err.message });
    } finally {
      setAcctSendingToMgr(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={requestOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg p-0">
        <SheetHeader className="p-6 pb-4 flex flex-row items-center justify-between gap-2">
          <SheetTitle className="text-lg">
            {isLoading ? "Loading…" : isError ? "Application details" : app ? `${app.first_name} ${app.last_name}` : "Application Not Found"}
          </SheetTitle>
          {app && !isLoading && (
            <Button
              variant={isEditing ? "ghost" : "outline"}
              size="sm"
              disabled={savingEdit}
              onClick={isEditing ? handleCancel : () => setIsEditing(true)}
              className="shrink-0"
            >
              {isEditing ? (
                <><X className="h-3.5 w-3.5 mr-1" /> Cancel</>
              ) : (
                <><Pencil className="h-3.5 w-3.5 mr-1" /> Edit</>
              )}
            </Button>
          )}
        </SheetHeader>

        {confirmDiscard && (
          <div role="alert" className="mx-6 mb-4 space-y-2 rounded-lg border border-border bg-muted p-3 text-sm">
            <p>You have unsaved changes. Keep editing or discard them to close.</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
              <Button variant="destructive" size="sm" onClick={() => { handleCancel(); setConfirmDiscard(false); onOpenChange(false); }}>Discard changes</Button>
            </div>
          </div>
        )}
        {isLoading ? (
          <div className="p-6 space-y-3">
            {/* stable-key-allow:skeleton */}
            {[1, 2, 3].map(i => <div key={i} className="h-6 bg-muted rounded animate-pulse" />)}
          </div>
        ) : isError ? (
          <div role="alert" className="space-y-3 p-6 text-sm">
            <p>Could not load this application. Please try again.</p>
            <Button variant="outline" onClick={() => { void refetch(); }}>Try again</Button>
          </div>
        ) : !app ? (
          <div className="p-6 text-sm text-muted-foreground">No application found for this record.</div>
        ) : (
          <ScrollArea className="h-[calc(100vh-100px)]">
            <fieldset disabled={savingEdit} className="min-w-0 p-6 pt-0 space-y-5">
              {/* Status Badges */}
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline" className={cn(
                  "text-xs",
                  app.license_status === "licensed"
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                    : "bg-amber-500/10 text-amber-400 border-amber-500/30"
                )}>
                  {app.license_status === "licensed" ? "Licensed" : "Unlicensed"}
                </Badge>
                {app.license_progress && (
                  <Badge variant="outline" className="text-xs bg-primary/10 text-primary border-primary/30">
                    {LICENSE_PROGRESS_LABELS[app.license_progress] || app.license_progress}
                  </Badge>
                )}
                <Badge variant="outline" className="text-xs">{app.status}</Badge>
                {app.started_training && (
                  <Badge variant="outline" className="text-xs bg-info/10 text-info border-info/30">
                    <GraduationCap className="h-3 w-3 mr-1" /> In Training
                  </Badge>
                )}
              </div>

              <Separator />

              {/* Contact Info */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contact</h4>
                {isEditing ? (
                  <div className="space-y-2">
                    <EditRow label="First Name" value={editForm.first_name} onChange={(v) => setField("first_name", v)} />
                    <EditRow label="Last Name" value={editForm.last_name} onChange={(v) => setField("last_name", v)} />
                    <EditRow label="Email" value={editForm.email} onChange={(v) => setField("email", v)} type="email" />
                    <EditRow label="Phone" value={editForm.phone} onChange={(v) => setField("phone", v)} type="tel" />
                    <EditRow label="Instagram" value={editForm.instagram_handle} onChange={(v) => setField("instagram_handle", v)} />
                    <EditRow label="City" value={editForm.city} onChange={(v) => setField("city", v)} />
                    <EditRow label="State" value={editForm.state} onChange={(v) => setField("state", v)} />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <a href={`mailto:${app.email}`} className="flex items-center gap-3 text-sm hover:text-primary transition-colors">
                      <Mail className="h-4 w-4 text-muted-foreground" />{app.email}
                    </a>
                    {phoneHref(app.phone) && (
                      <a href={phoneHref(app.phone)!} {...contactLinkProps(phoneHref(app.phone)!)} className="flex items-center gap-3 text-sm hover:text-primary transition-colors">
                        <Phone className="h-4 w-4 text-muted-foreground" />{app.phone}
                      </a>
                    )}
                    {app.instagram_handle && (
                      <a href={`https://instagram.com/${app.instagram_handle.replace("@", "")}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 text-sm hover:text-primary transition-colors">
                        <Instagram className="h-4 w-4 text-foreground" />@{app.instagram_handle.replace("@", "")}
                      </a>
                    )}
                    {(app.city || app.state) && (
                      <div className="flex items-center gap-3 text-sm text-muted-foreground">
                        <MapPin className="h-4 w-4" />{[app.city, app.state].filter(Boolean).join(", ")}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <Separator />

              {/* License Progress & Test Date (editable) */}
              {isEditing && (
                <>
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">License</h4>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm text-muted-foreground w-28 shrink-0">Progress</span>
                        <select
                          className="flex-1 h-9 rounded-md border border-input bg-background px-2 text-sm"
                          value={editForm.license_progress}
                          onChange={(e) => setField("license_progress", e.target.value)}
                        >
                          {LICENSE_PROGRESS_OPTIONS.map(([val, label]) => (
                            <option key={val} value={val}>{label}</option>
                          ))}
                        </select>
                      </div>
                      <EditRow label="Test Date" value={editForm.test_scheduled_date} onChange={(v) => setField("test_scheduled_date", v)} type="date" />
                      <EditRow label="Carrier" value={editForm.carrier} onChange={(v) => setField("carrier", v)} />
                      <EditRow label="NIPR" value={editForm.nipr_number} onChange={(v) => setField("nipr_number", v)} />
                      <EditRow label="Referral Source" value={editForm.referral_source} onChange={(v) => setField("referral_source", v)} />
                    </div>
                  </div>
                  <Separator />
                </>
              )}

              {/* Timeline */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Timeline</h4>
                <div className="space-y-1.5 text-sm">
                  <TimelineRow label="Applied" date={app.created_at} />
                  <TimelineRow label="First Contact" date={app.contacted_at} />
                  <TimelineRow label="Last Contact" date={app.last_contacted_at} />
                  <TimelineRow label="Qualified" date={app.qualified_at} />
                  <TimelineRow label="Contracted" date={app.contracted_at} />
                  {app.test_scheduled_date && (
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground flex items-center gap-2">
                        <Calendar className="h-3.5 w-3.5" /> Test Scheduled
                      </span>
                      <span>{app.test_scheduled_date}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Experience */}
              {(app.previous_company || app.years_experience) && (
                <>
                  <Separator />
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Experience</h4>
                    <div className="space-y-1.5 text-sm">
                      {app.previous_company && (
                        <div className="flex items-center gap-3">
                          <Building2 className="h-4 w-4 text-muted-foreground" />
                          <span>{app.previous_company}</span>
                          {app.years_experience ? <span className="text-muted-foreground">({app.years_experience} yrs)</span> : null}
                        </div>
                      )}
                      {app.desired_income && (
                        <div className="text-muted-foreground">
                          Desired Income: <span className="text-foreground font-medium">${Number(app.desired_income).toLocaleString()}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* Motivation — the applicant's own words on why they want to join.
                  Required at submit (min 25 chars); the highest-signal line a
                  recruiter reads when deciding who to call first. */}
              {app.motivation && (
                <>
                  <Separator />
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-2">
                      <Quote className="h-3.5 w-3.5" />
                      Why They Want To Join
                    </h4>
                    <p className="text-sm text-foreground whitespace-pre-wrap leading-relaxed bg-muted/30 rounded-lg p-3">
                      {app.motivation}
                    </p>
                  </div>
                </>
              )}

              {/* NIPR / Licensed States (read-only view) */}
              {!isEditing && (app.nipr_number || (app.licensed_states && app.licensed_states.length > 0) || (isAdmin && app.license_status === "licensed")) && (
                <>
                  <Separator />
                  <div className="space-y-2 text-sm">
                    {app.nipr_number && (
                      <div className="flex items-center gap-3">
                        <FileText className="h-4 w-4 text-muted-foreground" />
                        <span className="text-muted-foreground">NIPR:</span>
                        <span className="font-medium">{app.nipr_number}</span>
                      </div>
                    )}
                    {app.license_status === "licensed" && app.nipr_verified === true && (
                      <div className="flex items-center gap-3 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle className="h-4 w-4" />
                        <span>
                          License verified
                          {app.nipr_verified_at ? ` ${format(new Date(app.nipr_verified_at), "MMM d, yyyy")}` : ""}
                        </span>
                      </div>
                    )}
                    {/* Admin only (the component renders nothing for anyone else, matching the server).
                        The verified line above comes from the refetched row, never from a local patch. */}
                    <VerifyLicenseAction
                      applicationId={app.id}
                      name={`${app.first_name ?? ""} ${app.last_name ?? ""}`.trim() || "this applicant"}
                      firstName={app.first_name}
                      email={app.email}
                      npn={app.nipr_number}
                      licenseStatus={app.license_status}
                      verified={app.nipr_verified}
                      showNpnHint
                      onRecorded={() => {
                        void refetch();
                        void queryClient.invalidateQueries({ queryKey: ["licensed-inbox"] });
                        onRefresh?.();
                      }}
                    />
                    {app.licensed_states && app.licensed_states.length > 0 && (
                      <div className="text-muted-foreground">
                        Licensed States: <span className="text-foreground">{app.licensed_states.join(", ")}</span>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Notes */}
              <Separator />
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notes</h4>
                {isEditing ? (
                  <Textarea
                    value={editForm.notes}
                    onChange={(e) => setField("notes", e.target.value)}
                    rows={4}
                    placeholder="Add notes…"
                    className="text-sm"
                  />
                ) : app.notes ? (
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap leading-relaxed bg-muted/30 rounded-lg p-3">
                    {app.notes}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground italic">No notes yet</p>
                )}
              </div>

              {/* ═══ LICENSING DELEGATES ═══ */}
              {!isEditing && (
                <>
                  <Separator />
                  <CandidateGoalsNotesPanel
                    applicationId={app.id}
                    agentId={linkedAgentId}
                  />
                  <Separator />
                  <LicensingDelegateSection applicationId={app.id} />
                </>
              )}

              {/* ═══ AI INSIGHTS ═══ */}
              {!isEditing && (
                <>
                  <Separator />
                  <LeadInsightsPanel applicationId={app.id} />
                </>
              )}

              {/* ═══ CALL TRANSCRIPTS (AI) ═══ */}
              {!isEditing && (
                <>
                  <Separator />
                  <CallTranscriptsSection applicationId={app.id} agentId={linkedAgentId} />
                </>
              )}

              {isAdmin && linkedAgent && !isEditing && (
                <>
                  <Separator />
                  <div className="space-y-3 p-3 rounded-lg bg-primary/5 border border-primary/20">
                    <Label className="flex items-center gap-2 text-primary">
                      <KeyRound className="h-4 w-4" />
                      Account Management
                    </Label>

                    {linkedAgent.user_id ? (
                      <>
                        {/* Current email */}
                        <div className="space-y-1.5">
                          <p className="text-xs text-muted-foreground">
                            Login email: <span className="font-medium text-foreground">{linkedAgent.profileEmail || "—"}</span>
                          </p>
                          <div className="flex gap-2">
                            <Input
                              value={acctNewEmail}
                              onChange={(e) => setAcctNewEmail(e.target.value)}
                              placeholder="New email address"
                              type="email"
                              className="text-sm"
                            />
                            <Button size="sm" variant="outline" onClick={handleAcctUpdateEmail} disabled={acctBusy || !acctNewEmail.trim()}>
                              {acctUpdatingEmail ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                            </Button>
                          </div>
                        </div>

                        {/* Password reset */}
                        <div className="space-y-1.5">
                          <p className="text-xs text-muted-foreground">Reset password:</p>
                          <div className="flex gap-2">
                            <Input
                              value={acctNewPassword}
                              onChange={(e) => setAcctNewPassword(e.target.value)}
                              placeholder="New password (min 6 chars)"
                              type="password"
                              className="text-sm"
                            />
                            <Button size="sm" variant="outline" onClick={handleAcctResetPassword} disabled={acctBusy || acctNewPassword.length < 6}>
                              {acctResettingPw ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                            </Button>
                          </div>
                        </div>

                        {/* Send portal login */}
                        <Button size="sm" variant="secondary" onClick={handleAcctSendLogin} disabled={acctBusy} className="w-full">
                          {acctSendingLogin ? (
                            <><Loader2 className="h-3.5 w-3.5 animate-spin mr-2" />Sending...</>
                          ) : (
                            <><Send className="h-3.5 w-3.5 mr-2" />Send Portal Login</>
                          )}
                        </Button>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground italic">No login account created yet. Use Send Login to Manager to share a sign-in link.</p>
                    )}

                    {/* Send login to manager */}
                    {linkedAgent.invited_by_manager_id && (
                      <Button size="sm" variant="outline" onClick={handleAcctSendToManager} disabled={acctBusy} className="w-full">
                        {acctSendingToMgr ? (
                          <><Loader2 className="h-3.5 w-3.5 animate-spin mr-2" />Sending to Manager...</>
                        ) : (
                          <><Mail className="h-3.5 w-3.5 mr-2" />Send Login Link to Manager</>
                        )}
                      </Button>
                    )}
                  </div>
                </>
              )}

              {/* Save / Quick Actions */}
              <Separator />
              {isEditing ? (
                <Button onClick={handleSave} disabled={savingEdit || !editForm.first_name.trim() || !editForm.email.trim()} className="w-full">
                  {savingEdit && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Save Changes
                </Button>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {phoneHref(app.phone) && (
                    <Button variant="outline" size="sm" asChild>
                      <a href={phoneHref(app.phone)!} {...contactLinkProps(phoneHref(app.phone)!)}><Phone className="h-3.5 w-3.5 mr-1.5" /> Call</a>
                    </Button>
                  )}
                  <Button variant="outline" size="sm" asChild>
                    <a href={`mailto:${app.email}`}><Mail className="h-3.5 w-3.5 mr-1.5" /> Email</a>
                  </Button>
                </div>
              )}
            </fieldset>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  );
}

function EditRow({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm text-muted-foreground w-28 shrink-0">{label}</span>
      <Input aria-label={label} className="flex-1 h-9 text-sm" type={type} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function TimelineRow({ label, date }: { label: string; date: string | null | undefined }) {
  if (!date) return null;
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground flex items-center gap-2">
        <CheckCircle className="h-3.5 w-3.5 text-emerald-400" /> {label}
      </span>
      <span className="text-xs">{format(new Date(date), "MMM d, yyyy")}</span>
    </div>
  );
}
