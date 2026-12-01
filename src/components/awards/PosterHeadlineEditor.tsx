import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRolePreview } from "@/hooks/useRolePreview";
import { supabase } from "@/integrations/supabase/client";
import { PosterAmountEditor } from "./PosterAmountEditor";

type Props = { day: string; title: string; saved: string | null; userId: string; amount?: { original: number; saved: number | null } };

export function PosterHeadlineEditor(props: Props) {
  const { isPreviewing } = useRolePreview();
  const permission = useQuery({
    queryKey: ["edit-award-poster-access", props.userId],
    enabled: !isPreviewing,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("can_edit_award_poster");
      if (error) throw error;
      return data === true;
    },
    staleTime: 30_000,
  });
  return !isPreviewing && permission.data ? <>
    {props.amount && <PosterAmountEditor day={props.day} userId={props.userId} {...props.amount} />}
    <Editor {...props} />
  </> : null;
}

function Editor({ day, title, saved, userId }: Props) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(title);
  const [expected, setExpected] = useState(saved);
  const [future, setFuture] = useState(false);
  const [message, setMessage] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("save_award_poster_headline", {
        p_day: day, p_headline: draft.trim(), p_future: future, p_expected: expected,
      });
      if (error) throw error;
      if (data !== draft.trim()) throw new Error("Save could not be verified");
      return data;
    },
    onSuccess: value => {
      client.setQueryData(["award-poster-headline", userId, day], value);
      setMessage(future ? "Saved for this edition and future daily posters." : "Headline saved for this edition.");
      setOpen(false);
    },
    onError: error => {
      if ("code" in error && error.code === "40001") {
        void client.invalidateQueries({ queryKey: ["award-poster-headline", userId, day] });
        setMessage("The headline changed elsewhere. Reopen the editor to use the latest version.");
        setOpen(false);
      } else setMessage("The headline could not be saved. Your edit is still here.");
    },
  });
  return <div className="daily-awards__editor">
    {open ? <form onSubmit={e => { e.preventDefault(); if (draft.trim() && !save.isPending) save.mutate(); }}>
      <label>Production headline
        <Input value={draft} maxLength={60} required autoFocus disabled={save.isPending} onChange={e => setDraft(e.target.value)} />
      </label>
      <label className="daily-awards__future"><input type="checkbox" checked={future} disabled={save.isPending} onChange={e => setFuture(e.target.checked)} /> Use for future daily posters</label>
      <div className="daily-awards__actions"><Button size="sm" type="submit" disabled={save.isPending || !draft.trim()}>{save.isPending ? "Saving…" : "Save headline"}</Button>
        <Button size="sm" type="button" variant="outline" disabled={save.isPending} onClick={() => { setOpen(false); setMessage(""); }}>Cancel</Button></div>
    </form> : <Button size="sm" variant="outline" onClick={() => {
      setDraft(title); setExpected(saved); setFuture(false); setMessage(""); setOpen(true);
    }}>Edit headline</Button>}
    {message && <p role="status">{message}</p>}
  </div>;
}
