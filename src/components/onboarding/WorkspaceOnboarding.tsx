import { useCallback } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { RequiredSalesCourse } from "@/components/course/RequiredSalesCourse";
import { useAuth } from "@/hooks/useAuth";
import { orientationFilms, readOrientation, type OrientationStatus } from "@/lib/orientationProgress";
import { ApplicantHome } from "./ApplicantHome";
import { RequiredOrientationFilm } from "./RequiredOrientationFilm";

export function WorkspaceOnboarding() {
  const { user, retryRoles, signOut } = useAuth();
  const client = useQueryClient();
  const userId = user?.id;
  const key = ["workspace-orientation", userId];
  const status = useQuery({ queryKey: key, queryFn: readOrientation, enabled: !!userId, retry: 1 });
  const completed = useCallback(() => {
    void client.invalidateQueries({ queryKey: ["workspace-orientation", userId], exact: true });
    retryRoles();
    // A tab receiving this event checks the server with its own session.
    try { localStorage.setItem("galaxy-training-finished", JSON.stringify({ userId, at: Date.now() })); } catch { return; }
  }, [client, userId, retryRoles]);
  const data = status.data;
  const film = data?.film;
  const final = film === "field-guide" || film === "new-agent-welcome";
  const advance = (next: OrientationStatus) => {
    client.setQueryData(key, next);
    if (!next.film) void client.invalidateQueries({ queryKey: key, exact: true });
  };
  return <main className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
    <div className="flex items-center justify-between gap-3"><GalaxyLogo className="h-8 w-auto" />
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void signOut()}>Sign out</Button></div>
    <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard">Back Home</Link></Button>
    <p className="text-sm text-muted-foreground">Follow the onboarding guide at your own pace. Your progress is saved, and you can return to your workspace at any time.</p>
    {status.isPending ? <p role="status">Checking your training progress…</p>
      : !data || status.isError ? <><div role="alert">Galaxy couldn’t check your training progress.</div>
        <Button onClick={() => void status.refetch()} disabled={status.isFetching}>Retry progress check</Button><ApplicantHome /></>
      : data.training_required === false ? <section className="space-y-3">
        <h1 className="text-2xl font-bold">Review training when you need it</h1>
        <p>You do not need to repeat the new-agent onboarding videos.</p>
        <Button asChild><Link to="/dashboard/training/library">Open training library</Link></Button></section>
      : film ? <>
        <header className="space-y-2"><p className="text-sm font-medium text-muted-foreground">{data.track === "licensed" ? "Licensed agent onboarding" : "Licensing onboarding"} · Video {final ? 2 : 1} of 2</p>
          <h1 className="text-3xl font-bold">{orientationFilms[film].title}</h1>
          <p>{orientationFilms[film].durationLabel} · Galaxy saves your place.</p>
          <p>{typeof data.sales_passed_count === "number" ? `${data.sales_passed_count} of 6 sales lessons already passed.` : "Your saved sales lessons count toward completion."} {data.sales_complete ? "Finish onboarding to complete training." : "After both videos, continue the sales course."}</p></header>
        <RequiredOrientationFilm key={film} film={film} start={data.position} autoPlay={final} onAdvance={advance} />
      </> : data.orientation_complete && data.sales_complete === false ? <>
        <header className="space-y-2"><p className="text-sm font-medium text-muted-foreground">Onboarding videos complete</p>
          <h1 className="text-3xl font-bold">Free sales course</h1>
          <p>Watch each lesson and pass its quiz. Your saved lessons count toward completion.</p></header>
        <RequiredSalesCourse onComplete={completed} />
      </> : data.workspace_eligible && data.sales_complete ? <section className="space-y-2">
        <h1 className="text-2xl font-bold">Training complete</h1><p role="status">Your completed training is saved.</p>
        <Button asChild><Link to="/dashboard/my-leads">Open My Leads</Link></Button></section>
      : <>{data.sales_complete && data.orientation_complete && <p role="status">All required training is complete. Check your application status below.</p>}<ApplicantHome /></>}
  </main>;
}
