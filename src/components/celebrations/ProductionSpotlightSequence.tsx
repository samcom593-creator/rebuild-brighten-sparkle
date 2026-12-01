import { useEffect, useRef, useState, type CSSProperties } from "react";
import { getAvatarUrl } from "@/components/ui/AgentAvatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import "./daily-production-spotlight.css";

export type RankedProducer = { id: string; name: string; ap: number; deals: number };
export type ProductionSpotlight = {
  day: string;
  producer: RankedProducer & { photo_url: string | null };
  leaders?: RankedProducer[];
};

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const runnersPerPage = 4;
const boardPageMs = 2800;

export function ProductionSpotlightSequence({ result, onClose }: { result: ProductionSpotlight; onClose: () => void }) {
  const winner = result.producer;
  const runners = result.leaders?.filter(row => row.id !== winner.id) ?? [];
  const pages = result.leaders?.length ? Math.max(1, Math.ceil(runners.length / runnersPerPage)) : 0;
  const [page, setPage] = useState(0);
  const [photoFailed, setPhotoFailed] = useState(false);
  const onBoard = page < pages;
  const avatar = photoFailed ? null : getAvatarUrl(winner.photo_url);
  const latestClose = useRef(onClose);
  useEffect(() => { latestClose.current = onClose; }, [onClose]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (onBoard) setPage(page + 1);
      else latestClose.current();
    }, onBoard ? boardPageMs : 5000);
    return () => window.clearTimeout(timer);
  }, [onBoard, page]);
  const date = dayLabel.format(new Date(result.day));
  const offset = page * runnersPerPage;
  return <Dialog open modal={false} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent
      className="daily-spotlight p-0"
      onOpenAutoFocus={event => event.preventDefault()}
      onCloseAutoFocus={event => event.preventDefault()}
    >
      {onBoard ? <div className="daily-spotlight-board">
        <img className="daily-spotlight-brand" src="/img/galaxy-financial-logo.webp" alt="Galaxy Financial" />
        <DialogTitle>Production leaderboard</DialogTitle>
        <DialogDescription>{date} · Posted annual premium</DialogDescription>
        <ol className="daily-spotlight-ranks" aria-label="Ranked producers">
          <li className="daily-spotlight-rank-first"><span>01</span><b>{winner.name}</b><strong>{money.format(winner.ap)}</strong></li>
          {runners.slice(offset, offset + runnersPerPage).map((person, index) =>
            <li key={person.id} value={offset + index + 2} className="daily-spotlight-runner" style={{ "--drop-delay": `${index * 65}ms` } as CSSProperties}>
              <span>{String(offset + index + 2).padStart(2, "0")}</span><b>{person.name}</b><strong>{money.format(person.ap)}</strong>
            </li>)}
        </ol>
        <div className="daily-spotlight-board-footer">
          {pages > 1 && <span>Page {page + 1} of {pages}</span>}
          <button type="button" onClick={() => setPage(pages)}>Show top producer</button>
        </div>
      </div> : <div className="daily-spotlight-reveal">
        <div className="daily-spotlight-portrait" aria-hidden="true">
          {avatar && <img src={avatar} alt="" decoding="async" fetchPriority="low" onError={() => setPhotoFailed(true)} referrerPolicy="no-referrer" />}
        </div>
        <div className="daily-spotlight-copy">
          <img className="daily-spotlight-brand" src="/img/galaxy-financial-logo.webp" alt="Galaxy Financial" />
          <DialogTitle aria-live="polite">Top Producer</DialogTitle>
          <p className="daily-spotlight-name">{winner.name}</p>
          <p className="daily-spotlight-ap">{money.format(winner.ap)}</p>
          <DialogDescription>{winner.deals} posted {winner.deals === 1 ? "deal" : "deals"} · {date} · Annual premium</DialogDescription>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
