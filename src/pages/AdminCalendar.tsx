import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, addDays, subDays, getDay, parseISO } from "date-fns";
import { motion, AnimatePresence } from "framer-motion";
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
  PointerSensor, TouchSensor, useSensor, useSensors,
  type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import {
  ChevronLeft, ChevronRight, Plus, Check, Trash2, Clock, Download,
  Camera, Pencil, GripVertical, Loader2, Repeat, RefreshCw, Calendar,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { WorkflowRpc } from "@/integrations/supabase/workflow-rpcs";
import { COMMON_ZONES, isValidTimeZone, viewerTimeZone } from "@/lib/calendarTime";
import { blockDeploymentRefreshWhile, holdDeploymentSubmission } from "@/lib/deploymentRefresh";
import { readDeploymentDraft, writeDeploymentDraft } from "@/lib/deploymentDrafts";
import { plannerGoogleCalendarUrl, plannerICS, plannerOccurrenceId } from "@/lib/plannerCalendar";
import { useAuth } from "@/hooks/useAuth";
import { useSoundEffects } from "@/hooks/useSoundEffects";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { PageHeader } from "@/components/ui/page-header";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useIsMobile } from "@/hooks/use-mobile";

const CATEGORIES = [
  { key: "recruiting", label: "Recruiting", color: "bg-info", text: "text-info", border: "border-info/30" },
  { key: "sales", label: "Sales", color: "bg-emerald-500", text: "text-emerald-400", border: "border-emerald-500/30" },
  { key: "content", label: "Content", color: "bg-purple-500", text: "text-purple-400", border: "border-purple-500/30" },
  { key: "admin", label: "Admin", color: "bg-muted-foreground", text: "text-muted-foreground", border: "border-border" },
  { key: "fitness", label: "Fitness", color: "bg-orange-500", text: "text-orange-400", border: "border-orange-500/30" },
  { key: "personal", label: "Personal", color: "bg-pink-500", text: "text-foreground", border: "border-pink-500/30" },
] as const;

const HOURS = Array.from({ length: 17 }, (_, i) => i + 6);

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface CalendarBlock {
  id: string;
  title: string;
  start_hour: number;
  end_hour: number;
  block_date: string;
  category: string;
  completed: boolean;
  notes: string | null;
}

interface RecurringBlock {
  id: string;
  title: string;
  start_hour: number;
  end_hour: number;
  category: string;
  notes: string | null;
  recurrence_type: string;
  day_of_week: number | null;
  is_active: boolean;
}

interface ParsedBlock {
  id: string;
  title: string;
  start_hour: number;
  end_hour: number;
  category: string;
}

const PLANNER_DRAFT = "planner:block";

interface PlannerDraft {
  date: string;
  timeZone: string;
  newBlockId: string | null;
  editingBlock: CalendarBlock | null;
  title: string;
  start: number;
  end: number;
  category: string;
  notes: string;
  repeat: "none" | "daily" | "weekly";
  initial: string;
}

function plannerDraft(value: unknown): PlannerDraft | null {
  if (!value || typeof value !== "object") return null;
  const item = value as PlannerDraft;
  if (typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)
      || !Number.isFinite(Date.parse(item.date)) || !isValidTimeZone(item.timeZone)
      || typeof item.title !== "string" || typeof item.notes !== "string" || typeof item.initial !== "string"
      || !Number.isInteger(item.start) || item.start < 0 || item.start > 23
      || !Number.isInteger(item.end) || item.end < 1 || item.end > 24
      || !CATEGORIES.some((category) => category.key === item.category)
      || !["none", "daily", "weekly"].includes(item.repeat)
      || !(typeof item.newBlockId === "string" || typeof item.editingBlock?.id === "string")) return null;
  return item;
}

function formSnapshot(values: Pick<PlannerDraft, "title" | "start" | "end" | "category" | "notes" | "repeat">) {
  return JSON.stringify(values);
}

function getCategoryStyle(key: string) {
  return CATEGORIES.find(c => c.key === key) || CATEGORIES[3];
}

function formatHour(h: number) {
  if (h === 0 || h === 24) return "12 AM";
  if (h === 12) return "12 PM";
  return h > 12 ? `${h - 12} PM` : `${h} AM`;
}

const DAY_COLUMNS = "id,title,start_hour,end_hour,block_date,category,completed,notes";
const RECURRING_COLUMNS = "id,title,start_hour,end_hour,category,notes,recurrence_type,day_of_week,is_active";

type DayInput = Pick<CalendarBlock, "id" | "title" | "start_hour" | "end_hour" | "block_date" | "category" | "notes"> & {
  user_id: string;
};

async function saveDayBlocks(inserts: DayInput[]): Promise<CalendarBlock[]> {
  const ids = inserts.map((block) => block.id);
  const { error: writeError } = await supabase.from("admin_calendar_blocks")
    .upsert(inserts, { onConflict: "id", ignoreDuplicates: true });
  if (writeError) throw writeError;
  const { data, error } = await supabase.from("admin_calendar_blocks").select(DAY_COLUMNS)
    .eq("user_id", inserts[0].user_id).in("id", ids);
  const saved = new Map(data?.map((block) => [block.id, block]));
  if (error || !data || !inserts.every((item) => {
    const current = saved.get(item.id);
    return current?.title === item.title && current.start_hour === item.start_hour
      && current.end_hour === item.end_hour && current.block_date === item.block_date
      && current.category === item.category && current.notes === item.notes;
  })) throw error ?? new Error("Calendar save could not be confirmed");
  return data;
}

function requireReceipt<Row>(response: { data: Row | null; error: unknown }): Row {
  if (response.error || !response.data) throw response.error ?? new Error("Calendar receipt was missing");
  return response.data;
}

function downloadICS(blocks: readonly CalendarBlock[], timeZone: string, filename: string) {
  const url = URL.createObjectURL(new Blob([plannerICS(blocks, timeZone)], { type: "text/calendar" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

// Draggable block component
function DraggableBlock({ block, isMobile, onToggle, onDelete, onEdit, onGoogle, onIcs, isRecurringOrigin, writing }: {
  block: CalendarBlock; isMobile: boolean; isRecurringOrigin?: boolean; writing: boolean;
  onToggle: () => void; onDelete: () => void; onEdit: () => void;
  onGoogle: () => void; onIcs: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: block.id, data: { block }, disabled: writing });
  const cat = getCategoryStyle(block.category);
  const span = block.end_hour - block.start_hour;

  return (
    <motion.div
      ref={setNodeRef}
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: isDragging ? 0.4 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className={cn(
        "flex-1 rounded-lg border px-3 py-2 transition-all group cursor-grab active:cursor-grabbing",
        cat.border,
        block.completed ? "bg-muted/30 opacity-60" : "bg-card hover:shadow-md"
      )}
      style={{ minHeight: span > 1 ? `${span * 56 - 8}px` : undefined }}
    >
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <button {...listeners} {...attributes} className="touch-none flex-shrink-0 text-muted-foreground/50 hover:text-muted-foreground">
            <GripVertical className="h-3.5 w-3.5" />
          </button>
          <div className={cn("w-2 h-2 rounded-full flex-shrink-0", cat.color)} />
          <span className={cn("text-sm font-medium truncate", block.completed && "line-through text-muted-foreground")}>
            {block.title}
          </span>
          {isRecurringOrigin && (
            <Repeat className="h-3 w-3 text-muted-foreground/50 flex-shrink-0" />
          )}
        </div>
        <div className={cn("flex items-center gap-0.5", isMobile ? "opacity-100" : "opacity-0 group-hover:opacity-100 transition-opacity")}>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onEdit} disabled={writing} title="Edit">
            <Pencil className="h-3 w-3 text-muted-foreground" />
          </Button>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onGoogle} title="Add to Google Calendar">
            <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onIcs} title="Export .ics">
            <Download className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onToggle} disabled={writing} title="Toggle complete">
            <Check className={cn("h-3.5 w-3.5", block.completed ? "text-emerald-400" : "text-muted-foreground")} />
          </Button>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-400" onClick={onDelete} disabled={writing} title="Delete">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-1 mt-0.5 text-[11px] text-muted-foreground">
        <Clock className="h-2.5 w-2.5" />
        {formatHour(block.start_hour)} – {formatHour(block.end_hour)}
      </div>
      {block.notes && <p className="text-[11px] text-muted-foreground/70 mt-0.5 truncate">{block.notes}</p>}
    </motion.div>
  );
}

// Droppable hour slot
function DroppableHourSlot({ hour, children, isOver }: { hour: number; children: React.ReactNode; isOver?: boolean }) {
  const { setNodeRef, isOver: dropping } = useDroppable({ id: `hour-${hour}` });
  const active = isOver || dropping;
  return (
    <div ref={setNodeRef} className={cn("flex-1 p-1 flex gap-1 min-h-[56px] transition-colors rounded", active && "bg-primary/10 ring-1 ring-primary/30")}>
      {children}
    </div>
  );
}

export default function AdminCalendar() {
  const { user } = useAuth();
  const { playSound } = useSoundEffects();
  const isMobile = useIsMobile();
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [timeZone, setTimeZone] = useState(viewerTimeZone);
  const [writing, setWriting] = useState(false);
  const writeInFlight = useRef(false);
  const queryClient = useQueryClient();

  // Add/Edit dialog state
  const [showAdd, setShowAdd] = useState(false);
  const [editingBlock, setEditingBlock] = useState<CalendarBlock | null>(null);
  const [newBlockId, setNewBlockId] = useState<string | null>(null);
  const [formInitial, setFormInitial] = useState("");
  const [recoverable, setRecoverable] = useState<PlannerDraft | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formStartHour, setFormStartHour] = useState(9);
  const [formEndHour, setFormEndHour] = useState(10);
  const [formCategory, setFormCategory] = useState("admin");
  const [formNotes, setFormNotes] = useState("");
  const [formRepeat, setFormRepeat] = useState<"none" | "daily" | "weekly">("none");

  // AI scan state
  const [showScan, setShowScan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [parsedBlocks, setParsedBlocks] = useState<ParsedBlock[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // DnD state
  const [activeBlock, setActiveBlock] = useState<CalendarBlock | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } })
  );

  const [showRecurring, setShowRecurring] = useState(false);
  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const workingValues = useMemo(() => ({
    title: formTitle, start: formStartHour, end: formEndHour, category: formCategory, notes: formNotes, repeat: formRepeat,
  }), [formTitle, formStartHour, formEndHour, formCategory, formNotes, formRepeat]);
  const workingSnapshot = formSnapshot(workingValues);
  const dirty = showAdd && workingSnapshot !== formInitial;

  useEffect(() => {
    setRecoverable(user?.id ? plannerDraft(readDeploymentDraft(user.id, PLANNER_DRAFT)) : null);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || !dirty) return;
    writeDeploymentDraft(user.id, PLANNER_DRAFT, {
      ...workingValues, date: dateStr, timeZone, newBlockId, editingBlock, initial: formInitial,
    });
  }, [user?.id, dirty, workingValues, dateStr, timeZone, newBlockId, editingBlock, formInitial]);

  useEffect(() => blockDeploymentRefreshWhile(() => dirty || writing || scanning || showPreview),
    [dirty, writing, scanning, showPreview]);

  const clearDraft = () => {
    if (user?.id) writeDeploymentDraft(user.id, PLANNER_DRAFT, null);
    setRecoverable(null);
  };

  const closeBlockForm = () => {
    setShowAdd(false);
    clearDraft();
  };

  const restoreBlockForm = (saved: PlannerDraft) => {
    setSelectedDate(parseISO(saved.date));
    setTimeZone(saved.timeZone);
    setNewBlockId(saved.newBlockId);
    setEditingBlock(saved.editingBlock);
    setFormTitle(saved.title);
    setFormStartHour(saved.start);
    setFormEndHour(saved.end);
    setFormCategory(saved.category);
    setFormNotes(saved.notes);
    setFormRepeat(saved.repeat);
    setFormInitial(saved.initial);
    setShowAdd(true);
    setRecoverable(null);
  };

  const dayOfWeek = getDay(selectedDate);
  const dayKey = ["admin-planner-day", user?.id, dateStr];
  const recurringKey = ["admin-planner-recurrences", user?.id];
  const day = useQuery({
    queryKey: dayKey, enabled: Boolean(user?.id),
    queryFn: async () => requireReceipt(await supabase.from("admin_calendar_blocks")
      .select(DAY_COLUMNS).eq("user_id", user!.id).eq("block_date", dateStr)
      .order("start_hour", { ascending: true })),
  });
  const recurring = useQuery({
    queryKey: recurringKey, enabled: Boolean(user?.id),
    queryFn: async () => requireReceipt(await supabase.from("recurring_calendar_blocks")
      .select(RECURRING_COLUMNS).eq("user_id", user!.id).order("created_at")),
  });
  const blocks = day.isSuccess ? day.data : [];
  const recurringBlocks = recurring.isSuccess ? recurring.data : [];
  const pendingRecurring = day.isSuccess && blocks.length === 0
    ? recurringBlocks.filter((block) => block.is_active && (block.recurrence_type === "daily"
        || (block.recurrence_type === "weekly" && block.day_of_week === dayOfWeek)))
    : [];
  const completedCount = blocks.filter((block) => block.completed).length;
  const completionPct = blocks.length > 0 ? Math.round((completedCount / blocks.length) * 100) : 0;

  const addDayReceipts = (receipts: CalendarBlock[]) => {
    queryClient.setQueryData<CalendarBlock[]>(dayKey, (previous) => {
      const keyed = new Map(previous?.map((block) => [block.id, block]));
      for (const block of receipts) keyed.set(block.id, block);
      return [...keyed.values()].sort((a, b) => a.start_hour - b.start_hour);
    });
  };

  const addRecurringReceipt = (receipt: RecurringBlock) => {
    queryClient.setQueryData<RecurringBlock[]>(recurringKey, (previous) => [
      ...(previous ?? []).filter((block) => block.id !== receipt.id), receipt,
    ]);
  };

  const performWrite = async (operation: () => Promise<void>) => {
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    const releaseSubmission = holdDeploymentSubmission();
    setWriting(true);
    try {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: dayKey, exact: true }),
        queryClient.cancelQueries({ queryKey: recurringKey, exact: true }),
      ]);
      await operation();
    } catch {
      toast.error("Could not confirm the calendar change", { description: "Your previous view and any unsaved entries are still available." });
      playSound("error");
    } finally {
      releaseSubmission();
      writeInFlight.current = false;
      setWriting(false);
    }
  };

  const applyRecurringBlocks = async () => {
    if (!user || pendingRecurring.length === 0) return;
    await performWrite(async () => {
      const inserts = await Promise.all(pendingRecurring.map(async (block) => ({
        id: await plannerOccurrenceId(block.id, dateStr),
        user_id: user.id, title: block.title, start_hour: block.start_hour,
        end_hour: block.end_hour, block_date: dateStr, category: block.category, notes: block.notes,
      })));
      const saved = await saveDayBlocks(inserts);
      addDayReceipts(saved);
      toast.success(`${saved.length} recurring blocks applied`);
      playSound("success");
    });
  };

  // Open add dialog for a specific hour
  const openAddDialog = (hour?: number) => {
    setEditingBlock(null);
    setNewBlockId(crypto.randomUUID());
    setFormInitial(formSnapshot({ title: "", start: hour ?? 9, end: (hour ?? 9) + 1, category: "admin", notes: "", repeat: "none" }));
    setFormTitle("");
    setFormStartHour(hour ?? 9);
    setFormEndHour((hour ?? 9) + 1);
    setFormCategory("admin");
    setFormNotes("");
    setFormRepeat("none");
    setShowAdd(true);
  };

  // Open edit dialog
  const openEditDialog = (block: CalendarBlock) => {
    setEditingBlock(block);
    setFormInitial(formSnapshot({
      title: block.title, start: block.start_hour, end: block.end_hour,
      category: block.category, notes: block.notes ?? "", repeat: "none",
    }));
    setFormTitle(block.title);
    setFormStartHour(block.start_hour);
    setFormEndHour(block.end_hour);
    setFormCategory(block.category);
    setFormNotes(block.notes || "");
    setFormRepeat("none");
    setShowAdd(true);
  };

  const handleSaveBlock = async () => {
    if (!formTitle.trim() || !user || formEndHour <= formStartHour) return;
    const values = {
      title: formTitle.trim(), start_hour: formStartHour, end_hour: formEndHour,
      category: formCategory, notes: formNotes || null,
    };
    await performWrite(async () => {
      if (editingBlock) {
        const saved = requireReceipt(await supabase.from("admin_calendar_blocks").update(values)
          .eq("user_id", user.id).eq("id", editingBlock.id).select(DAY_COLUMNS).single());
        addDayReceipts([saved]);
      } else if (newBlockId && formRepeat !== "none") {
        const occurrenceId = await plannerOccurrenceId(newBlockId, dateStr);
        const rpc = supabase.rpc.bind(supabase) as unknown as WorkflowRpc;
        const saved = requireReceipt(await rpc("save_planner_recurring_block", {
          p_id: newBlockId, p_occurrence_id: occurrenceId, p_block_date: dateStr,
          p_title: values.title, p_start_hour: values.start_hour, p_end_hour: values.end_hour,
          p_category: values.category, p_notes: values.notes, p_recurrence: formRepeat,
        }));
        if (saved.template?.id !== newBlockId || saved.block?.id !== occurrenceId) throw new Error("Recurring block receipt was incomplete");
        addRecurringReceipt(saved.template);
        addDayReceipts([saved.block]);
      } else if (newBlockId) {
        const saved = await saveDayBlocks([{ ...values, id: newBlockId, user_id: user.id, block_date: dateStr }]);
        addDayReceipts(saved);
      } else {
        throw new Error("No calendar block is selected");
      }
      toast.success(editingBlock ? "Block updated" : formRepeat !== "none" ? "Recurring block created" : "Block added");
      playSound("success");
      closeBlockForm();
    });
  };

  const toggleComplete = async (block: CalendarBlock) => {
    if (!user) return;
    await performWrite(async () => {
      const saved = requireReceipt(await supabase.from("admin_calendar_blocks")
        .update({ completed: !block.completed }).eq("user_id", user.id).eq("id", block.id)
        .eq("completed", block.completed).select(DAY_COLUMNS).single());
      addDayReceipts([saved]);
    });
  };

  const deleteBlock = async (id: string) => {
    if (!user) return;
    await performWrite(async () => {
      requireReceipt(await supabase.from("admin_calendar_blocks").delete()
        .eq("user_id", user.id).eq("id", id).select("id").single());
      queryClient.setQueryData<CalendarBlock[]>(dayKey, (previous) => previous?.filter((block) => block.id !== id));
      toast.success("Block removed");
      playSound("click");
    });
  };

  const exportICS = () => {
    downloadICS(blocks, timeZone, `galaxy-schedule-${dateStr}.ics`);
  };

  const toggleRecurringBlock = async (id: string, isActive: boolean) => {
    if (!user) return;
    await performWrite(async () => {
      const saved = requireReceipt(await supabase.from("recurring_calendar_blocks")
        .update({ is_active: !isActive }).eq("user_id", user.id).eq("id", id)
        .eq("is_active", isActive).select(RECURRING_COLUMNS).single());
      addRecurringReceipt(saved);
      toast.success(saved.is_active ? "Recurring block activated" : "Recurring block paused");
      playSound("click");
    });
  };

  const deleteRecurringBlock = async (id: string) => {
    if (!user) return;
    await performWrite(async () => {
      requireReceipt(await supabase.from("recurring_calendar_blocks").delete()
        .eq("user_id", user.id).eq("id", id).select("id").single());
      queryClient.setQueryData<RecurringBlock[]>(recurringKey, (previous) => previous?.filter((block) => block.id !== id));
      toast.success("Recurring block deleted");
      playSound("click");
    });
  };

  // DnD handlers
  const handleDragStart = (event: DragStartEvent) => {
    const block = event.active.data.current?.block as CalendarBlock;
    setActiveBlock(block || null);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveBlock(null);
    const { active, over } = event;
    if (!over || !user) return;
    const block = active.data.current?.block as CalendarBlock | undefined;
    if (!block) return;
    const targetHour = Number.parseInt(String(over.id).replace("hour-", ""), 10);
    if (!HOURS.includes(targetHour) || targetHour === block.start_hour) return;
    const duration = block.end_hour - block.start_hour;
    const newEnd = Math.min(targetHour + duration, 24);
    await performWrite(async () => {
      const saved = requireReceipt(await supabase.from("admin_calendar_blocks")
        .update({ start_hour: targetHour, end_hour: newEnd }).eq("user_id", user.id)
        .eq("id", block.id).eq("start_hour", block.start_hour).eq("end_hour", block.end_hour)
        .select(DAY_COLUMNS).single());
      addDayReceipts([saved]);
      toast.success(`Moved to ${formatHour(targetHour)}`);
      playSound("whoosh");
    });
  };

  // AI Screenshot scan
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanning(true);
    setShowScan(false);

    try {
      const reader = new FileReader();
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          const result = reader.result as string;
          resolve(result.split(",")[1]);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const { data, error } = await supabase.functions.invoke("parse-schedule-image", {
        body: { imageBase64: base64, mimeType: file.type },
      });

      if (error) throw error;
      const rows: unknown = data?.blocks;
      if (!Array.isArray(rows)) throw new Error("No calendar blocks were returned");
      const parsed = rows.map((row: Omit<ParsedBlock, "id">): ParsedBlock => {
        if (typeof row?.title !== "string" || !row.title.trim() || !Number.isInteger(row.start_hour)
          || row.start_hour < 0 || !Number.isInteger(row.end_hour) || row.end_hour > 24
          || row.start_hour >= row.end_hour || !CATEGORIES.some((category) => category.key === row.category)) {
          throw new Error("The scan returned an invalid calendar block");
        }
        return { ...row, id: crypto.randomUUID() };
      });
      if (parsed.length === 0) {
        toast.error("No schedule blocks detected in image"); playSound("error");
        setScanning(false);
        return;
      }
      setParsedBlocks(parsed);
      setShowPreview(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to parse schedule image"); playSound("error");
    } finally {
      setScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const confirmParsedBlocks = async () => {
    if (!user || parsedBlocks.length === 0) return;
    await performWrite(async () => {
      const inserts = parsedBlocks.map((block) => ({ ...block, user_id: user.id, block_date: dateStr, notes: null }));
      const saved = await saveDayBlocks(inserts);
      addDayReceipts(saved);
      toast.success(`${saved.length} scanned blocks added`);
      playSound("celebrate");
      setShowPreview(false);
      setParsedBlocks([]);
    });
  };

  // Check if a block title matches any recurring block (simple heuristic)
  const isRecurringOrigin = (block: CalendarBlock) => {
    return recurringBlocks.some(rb =>
      rb.title === block.title && rb.start_hour === block.start_hour && rb.end_hour === block.end_hour
    );
  };

  return (
    <>
      <div className="max-w-4xl mx-auto p-4 md:p-6">
        <PageHeader
          accent="cyan"
          eyebrow="Admin · Planning"
          eyebrowIcon={<Calendar className="h-3 w-3" />}
          title="Day Planner"
          subtitle="Block your day for maximum productivity. Drag to reorder, AI-scan a paper calendar, export to ICS."
          actions={
            <div className={cn("flex items-center gap-2 flex-wrap")}>
              <Button variant="outline" size="sm" onClick={() => setShowRecurring(true)} disabled={writing}>
                <Repeat className="h-4 w-4 mr-1" /> Recurring
              </Button>
              <Button variant="outline" size="sm" onClick={() => { setShowScan(true); }} disabled={scanning || writing || !day.isSuccess}>
                {scanning ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />}
                {scanning ? "Scanning…" : "AI Scan"}
              </Button>
              <Button variant="outline" size="sm" onClick={exportICS} disabled={blocks.length === 0}>
                <Download className="h-4 w-4 mr-1" /> Export
              </Button>
              <Button size="sm" onClick={() => openAddDialog()} disabled={writing || !day.isSuccess}>
                <Plus className="h-4 w-4 mr-1" /> Add Block
              </Button>
            </div>
          }
        />

        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" aria-label="Previous day" disabled={writing} onClick={() => setSelectedDate((date) => subDays(date, 1))}>
              <ChevronLeft className="h-5 w-5" />
            </Button>
            <div className="text-center">
              <p className="text-lg font-semibold">{format(selectedDate, "EEEE")}</p>
              <p className="text-sm text-muted-foreground">{format(selectedDate, "MMMM d, yyyy")}</p>
            </div>
            <Button variant="ghost" size="icon" aria-label="Next day" disabled={writing} onClick={() => setSelectedDate((date) => addDays(date, 1))}>
              <ChevronRight className="h-5 w-5" />
            </Button>
          </div>
          <Select value={timeZone} onValueChange={setTimeZone}>
            <SelectTrigger aria-label="Planner time zone" className="w-auto min-w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {!COMMON_ZONES.some(({ value }) => value === viewerTimeZone()) && <SelectItem value={viewerTimeZone()}>{viewerTimeZone()}</SelectItem>}
              {COMMON_ZONES.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {!day.isSuccess && (
          <div className="rounded-md border border-border p-4" role="status">
            {day.isPending ? "Loading this day's plan…" : "This day's plan is unavailable."}
            {day.isError && <Button className="ml-2" size="sm" variant="outline" onClick={() => void day.refetch()}>Retry</Button>}
          </div>
        )}

        {recoverable && !showAdd && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-border p-3" role="status">
            <span className="mr-auto text-sm">Unsaved planner draft</span>
            <Button size="sm" variant="ghost" onClick={clearDraft}>Discard</Button>
            <Button size="sm" disabled={writing} onClick={() => restoreBlockForm(recoverable)}>Restore draft</Button>
          </div>
        )}

        {/* Recurring Blocks Banner */}
        {pendingRecurring.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-4 bg-primary/10 border border-primary/20 rounded-md p-4 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <RefreshCw className="h-4 w-4 text-primary flex-shrink-0" />
              <p className="text-sm text-foreground">
                <span className="font-medium">{pendingRecurring.length} recurring block{pendingRecurring.length !== 1 ? "s" : ""}</span>
                {" "}available for {format(selectedDate, "EEEE")}
              </p>
            </div>
            <Button size="sm" onClick={applyRecurringBlocks} disabled={writing}>
              Apply
            </Button>
          </motion.div>
        )}

        {day.isSuccess && <>
        {/* Day Progress */}
        <div className="mb-6 bg-card border border-border rounded-md p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium">Day Completion</span>
            <span className="text-sm text-muted-foreground">{completedCount}/{blocks.length} blocks</span>
          </div>
          <Progress value={completionPct} className="h-2" />
          <p className="text-xs text-muted-foreground mt-1">{completionPct}% done</p>
        </div>

        {/* Category Legend */}
        <div className="flex flex-wrap gap-2 mb-4">
          {CATEGORIES.map(c => (
            <Badge key={c.key} variant="outline" className={cn("text-xs", c.text, c.border)}>
              <div className={cn("w-2 h-2 rounded-full mr-1.5", c.color)} />
              {c.label}
            </Badge>
          ))}
        </div>

        {/* Hour Grid with DnD */}
        <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={() => setActiveBlock(null)}>
          <div className="bg-card border border-border rounded-md overflow-hidden">
            {HOURS.map(hour => {
              const hourBlocks = blocks.filter(b => b.start_hour === hour);
              const occupied = blocks.some(b => b.start_hour <= hour && b.end_hour > hour);
              return (
                <div key={hour} className="flex border-b border-border/50 min-h-[56px]">
                  <div className="w-16 md:w-20 flex-shrink-0 px-2 md:px-3 py-2 text-xs text-muted-foreground border-r border-border/50 flex items-start pt-3">
                    {formatHour(hour)}
                  </div>
                  <DroppableHourSlot hour={hour}>
                    <AnimatePresence>
                      {hourBlocks.map(block => (
                        <DraggableBlock
                          key={block.id}
                          block={block}
                          isMobile={isMobile}
                          writing={writing}
                          isRecurringOrigin={isRecurringOrigin(block)}
                          onToggle={() => toggleComplete(block)}
                          onDelete={() => deleteBlock(block.id)}
                          onEdit={() => openEditDialog(block)}
                          onGoogle={() => window.open(plannerGoogleCalendarUrl(block, timeZone), "_blank", "noopener")}
                          onIcs={() => downloadICS([block], timeZone, `${block.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.ics`)}
                        />
                      ))}
                    </AnimatePresence>
                    {!occupied && hourBlocks.length === 0 && (
                      <button
                        onClick={() => openAddDialog(hour)}
                        disabled={writing}
                        className="flex-1 rounded-lg border border-dashed border-border/30 hover:border-primary/30 hover:bg-primary/5 transition-colors flex items-center justify-center text-xs text-muted-foreground/40 min-h-[48px]"
                      >
                        +
                      </button>
                    )}
                  </DroppableHourSlot>
                </div>
              );
            })}
          </div>

          {/* Drag Overlay */}
          <DragOverlay>
            {activeBlock && (() => {
              const cat = getCategoryStyle(activeBlock.category);
              return (
                <div className={cn("rounded-lg border px-3 py-2 shadow-lg bg-card", cat.border)} style={{ width: 260 }}>
                  <div className="flex items-center gap-2">
                    <div className={cn("w-2 h-2 rounded-full", cat.color)} />
                    <span className="text-sm font-medium">{activeBlock.title}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {formatHour(activeBlock.start_hour)} – {formatHour(activeBlock.end_hour)}
                  </div>
                </div>
              );
            })()}
          </DragOverlay>
        </DndContext>
        </>}
      </div>

      {/* Hidden file input for AI scan */}
      <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />

      {/* AI Scan Dialog */}
      <Dialog open={showScan} onOpenChange={setShowScan}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>AI Schedule Scan</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">
              Upload a screenshot of your schedule and AI will automatically extract time blocks.
            </p>
            <Button className="w-full" onClick={() => { fileInputRef.current?.click(); }}>
              <Camera className="h-4 w-4 mr-2" /> Choose Image
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Parsed Blocks Preview */}
      <Dialog open={showPreview} onOpenChange={(open) => { if (!writing) setShowPreview(open); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Scanned Blocks ({parsedBlocks.length})</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-4 max-h-[50vh] overflow-y-auto">
            {parsedBlocks.map((b) => {
              const cat = getCategoryStyle(b.category);
              return (
                <div key={b.id} className={cn("flex items-center justify-between rounded-lg border p-3", cat.border)}>
                  <div className="flex items-center gap-2 min-w-0">
                    <div className={cn("w-2 h-2 rounded-full flex-shrink-0", cat.color)} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{b.title}</p>
                      <p className="text-[11px] text-muted-foreground">{formatHour(b.start_hour)} – {formatHour(b.end_hour)} · {cat.label}</p>
                    </div>
                  </div>
                  <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-400" aria-label={`Remove ${b.title} from scan`} disabled={writing} onClick={() => setParsedBlocks((previous) => previous.filter((block) => block.id !== b.id))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })}
            {parsedBlocks.length === 0 && <p className="text-sm text-muted-foreground text-center">No blocks to add</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPreview(false)} disabled={writing}>Cancel</Button>
            <Button onClick={confirmParsedBlocks} disabled={writing || parsedBlocks.length === 0}>
              Add {parsedBlocks.length} Block{parsedBlocks.length !== 1 ? "s" : ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add/Edit Block Dialog */}
      <Dialog open={showAdd} onOpenChange={(open) => { if (!open && !writing) closeBlockForm(); }}>
        <DialogContent data-deployment-draft-managed>
          <DialogHeader>
            <DialogTitle>{editingBlock ? "Edit Time Block" : "Add Time Block"}</DialogTitle>
          </DialogHeader>
          <fieldset disabled={writing} className="space-y-4 py-4">
            <div>
              <label className="text-sm font-medium">Title</label>
              <Input aria-label="Block title" value={formTitle} onChange={e => setFormTitle(e.target.value)} placeholder="e.g. Cold Call Session" className="mt-1" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Start</label>
                <Select disabled={writing} value={String(formStartHour)} onValueChange={v => setFormStartHour(Number(v))}>
                  <SelectTrigger aria-label="Start time" className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {HOURS.map(h => <SelectItem key={h} value={String(h)}>{formatHour(h)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium">End</label>
                <Select disabled={writing} value={String(formEndHour)} onValueChange={v => setFormEndHour(Number(v))}>
                  <SelectTrigger aria-label="End time" className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {HOURS.filter(h => h > formStartHour).map(h => <SelectItem key={h} value={String(h)}>{formatHour(h)}</SelectItem>)}
                    <SelectItem value="23">{formatHour(23)}</SelectItem>
                    <SelectItem value="24">{formatHour(24)}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Category</label>
              <Select disabled={writing} value={formCategory} onValueChange={setFormCategory}>
                <SelectTrigger aria-label="Calendar category" className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map(c => (
                    <SelectItem key={c.key} value={c.key}>
                      <div className="flex items-center gap-2">
                        <div className={cn("w-2 h-2 rounded-full", c.color)} />
                        {c.label}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm font-medium">Notes (optional)</label>
              <Textarea aria-label="Block notes" value={formNotes} onChange={e => setFormNotes(e.target.value)} placeholder="Any details…" className="mt-1" rows={2} />
            </div>
            {/* Repeat Toggle - only for new blocks */}
            {!editingBlock && (
              <div className="space-y-2">
                <label className="text-sm font-medium">Repeat</label>
                <Select disabled={writing} value={formRepeat} onValueChange={v => { if (v === "none" || v === "daily" || v === "weekly") setFormRepeat(v); }}>
                  <SelectTrigger aria-label="Repeat calendar block" className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="weekly">Weekly ({DAY_NAMES[dayOfWeek]}s)</SelectItem>
                  </SelectContent>
                </Select>
                {formRepeat !== "none" && (
                  <p className="text-xs text-muted-foreground">
                    This block will auto-populate on {formRepeat === "daily" ? "every day" : `every ${DAY_NAMES[dayOfWeek]}`} when the day is empty.
                  </p>
                )}
              </div>
            )}
          </fieldset>
          <DialogFooter>
            <Button variant="outline" onClick={closeBlockForm} disabled={writing}>Cancel</Button>
            <Button onClick={handleSaveBlock} disabled={writing || !formTitle.trim() || formEndHour <= formStartHour}>
              {writing ? "Saving…" : editingBlock ? "Save Changes" : formRepeat !== "none" ? "Create Recurring" : "Add Block"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Manage Recurring Blocks Dialog */}
      <Dialog open={showRecurring} onOpenChange={setShowRecurring}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Repeat className="h-5 w-5" /> Recurring Blocks
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-4 max-h-[50vh] overflow-y-auto">
            {!recurring.isSuccess && (
              <p role="status" className="text-sm text-muted-foreground">
                {recurring.isPending ? "Loading recurring blocks…" : "Recurring blocks are unavailable."}
                {recurring.isError && <Button className="ml-2" size="sm" variant="outline" onClick={() => void recurring.refetch()}>Retry</Button>}
              </p>
            )}
            {recurring.isSuccess && recurringBlocks.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                No recurring blocks yet. Add a block with "Repeat" enabled to create one.
              </p>
            )}
            {recurringBlocks.map(rb => {
              const cat = getCategoryStyle(rb.category);
              return (
                <div key={rb.id} className={cn("flex items-center justify-between rounded-lg border p-3", cat.border, !rb.is_active && "opacity-50")}>
                  <div className="flex items-center gap-2 min-w-0">
                    <div className={cn("w-2 h-2 rounded-full flex-shrink-0", cat.color)} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{rb.title}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {formatHour(rb.start_hour)} – {formatHour(rb.end_hour)} · {rb.recurrence_type === "daily" ? "Every day" : `Every ${DAY_NAMES[rb.day_of_week ?? 0]}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <Switch aria-label={`Enable recurring block: ${rb.title}`}
                      checked={rb.is_active}
                      disabled={writing}
                      onCheckedChange={() => toggleRecurringBlock(rb.id, rb.is_active)}
                    />
                    <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-400" aria-label={`Delete recurring block ${rb.title}`} disabled={writing} onClick={() => deleteRecurringBlock(rb.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
