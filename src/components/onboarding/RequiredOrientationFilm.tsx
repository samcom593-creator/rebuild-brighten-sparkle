import { RequiredTrainingVideo } from "@/components/course/RequiredTrainingVideo";
import { orientationFilms, saveOrientation, type OrientationFilm, type OrientationStatus } from "@/lib/orientationProgress";

interface Props {
  film: OrientationFilm;
  start: number;
  autoPlay?: boolean;
  onAdvance: (status: OrientationStatus) => void;
}

export function RequiredOrientationFilm({ film, start, autoPlay = false, onAdvance }: Props) {
  return <RequiredTrainingVideo media={orientationFilms[film]} start={start} autoPlay={autoPlay}
    onCheckpoint={async position => {
      const next = await saveOrientation(film, position);
      if (next.film === film) return next.position;
      onAdvance(next);
      return null;
    }} />;
}
