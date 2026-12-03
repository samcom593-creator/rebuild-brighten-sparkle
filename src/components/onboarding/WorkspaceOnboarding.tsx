import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { useAuth } from "@/hooks/useAuth";
import { orientationFilms, readOrientation, type OrientationStatus } from "@/lib/orientationProgress";
import { ApplicantHome } from "./ApplicantHome";
import { RequiredOrientationFilm } from "./RequiredOrientationFilm";

export function WorkspaceOnboarding() {
  const { user, retryRoles, signOut } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["workspace-orientation", user?.id];
  const status = useQuery({ queryKey, queryFn: readOrientation, enabled: !!user, retry: 1 });
  if (status.isPending) return <PageSkeleton />;
  if (status.isError || !status.data) {
    return <main className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <section className="space-y-2">
        <p role="alert">Galaxy couldn’t check your video progress.</p>
        <Button onClick={() => void status.refetch()} disabled={status.isFetching}>Retry progress check</Button>
      </section>
      <ApplicantHome />
    </main>;
  }

  const { film, track, position } = status.data;
  if (!film) return <main className="mx-auto max-w-3xl px-4 py-8">
    {track && <div className="mb-4 space-y-2"><p role="status" className="font-semibold">Your onboarding videos are complete.</p>
      <Button variant="outline" onClick={retryRoles}>Check workspace access</Button></div>}
    <ApplicantHome />
  </main>;
  const media = orientationFilms[film];
  const final = film === "field-guide" || film === "new-agent-welcome";
  const onAdvance = (next: OrientationStatus) => {
    queryClient.setQueryData(queryKey, next);
    if (!next.film) retryRoles();
  };

  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 px-5 py-8 sm:py-12">
      <GalaxyLogo className="h-8 w-auto" />
      <header className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground">{track === "licensed" ? "Licensed agent onboarding" : "Licensing onboarding"} · Video {final ? 2 : 1} of 2</p>
        <h1 className="text-3xl font-bold tracking-tight">{media.title}</h1>
        <p className="text-sm text-muted-foreground">{media.durationLabel} · Finish both videos to complete this step. Galaxy saves your place.</p>
      </header>
      <RequiredOrientationFilm key={film} film={film} start={position} autoPlay={final} onAdvance={onAdvance} />
      <Button type="button" variant="ghost" onClick={() => void signOut()}>Sign out</Button>
    </main>
  );
}
