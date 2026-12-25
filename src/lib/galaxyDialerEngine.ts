import { create } from "zustand";
import { useAssignedDialQueue } from "@/lib/assignedDialQueue";

/**
 * The Galaxy Dialer line, held above every page (Sam, 2026-12-10: "they should be able to leave the call, switch to the
 * pipeline and type in pipeline info, or navigate the website while still on the phone"). The dialer page only shows
 * the line; leaving it keeps the phone, the call screen and the notes alive in a bar at the bottom of every page.
 * This module stays tiny: the app shell imports it on every page, and the heavy host loads only once a line starts.
 */
/** at: when Start was pressed. The seat is read again after it, so the phone in use always matches the dialer. */
export type DialerRun = { userId: string; campaign: string; round: number; at: number };

type DialerEngine = {
  run: DialerRun | null;
  /** The dialer page's stage while that page is open: the call screen sits exactly over it. Null on any other page. */
  slot: HTMLElement | null;
  /** "More controls": the dialer's own page in view (only on the dialer page). */
  engineShown: boolean;
  /** This tab let its phone go because the dialer started in another tab. */
  movedAway: boolean;
  /** Presses of Headset on the call screen; the dialer page opens its headset panel on each. */
  headsetAsk: number;
  /** The live call status the call screen sees (ready, incall, paused...) and when it last changed, this browser's clock.
   *  The dial page moves a quiet agent to another state only on a fresh "ready" (Sam 12-11, never mid-call). */
  callStatus: string | null;
  callStatusAt: number;
  initialLoginPause: boolean;
  setCallStatus: (status: string | null, initialLoginPause?: boolean) => void;
  manualControlVersion: number;
  manualPause: boolean;
  markManualControl: (pause: boolean) => void;
  /** Said once on the call screen after the dialer moved a quiet agent to another of their states. */
  moveNote: { text: string; at: number } | null;
  setMoveNote: (text: string | null) => void;
  /** The lead type the agent picked while on the phones (VET, FEX...). Held until their call and its result are done. */
  posRunning: boolean;
  setPosRunning: (running: boolean) => void;
  posOnly: boolean;
  selectPos: (enabled: boolean) => void;
  typeAsk: string | null;
  askType: (type: string | null) => void;
  start: (userId: string, campaign: string) => void;
  /** Back to the Start button; the next Start signs in on a fresh frame. */
  restart: () => void;
  /** What the Start screen says after the line was sent back to it without the agent asking (a failed seat check). */
  startNote: string | null;
  /** Back to the Start button with a note saying why. */
  bounce: (note: string) => void;
  handOver: () => void;
  setSlot: (slot: HTMLElement | null) => void;
  showEngine: (shown: boolean) => void;
  askHeadset: () => void;
};

let rounds = 0;

const backToStart = { run: null, posRunning: false, posOnly: false, typeAsk: null, engineShown: false, callStatus: null, initialLoginPause: false } as const;

export const useDialerEngine = create<DialerEngine>((set) => ({
  run: null,
  slot: null,
  engineShown: false,
  movedAway: false,
  headsetAsk: 0,
  callStatus: null,
  callStatusAt: 0,
  initialLoginPause: false,
  manualControlVersion: 0,
  manualPause: false,
  markManualControl: (pause) => set((s) => ({ manualControlVersion: s.manualControlVersion + 1, manualPause: pause })),
  moveNote: null,
  setMoveNote: (text) => set({ moveNote: text ? { text, at: Date.now() } : null }),
  posRunning: false,
  setPosRunning: (posRunning) => set({ posRunning }),
  posOnly: false,
  selectPos: (posOnly) => set({ posOnly, posRunning: false, typeAsk: null }),
  typeAsk: null,
  askType: (typeAsk) => set({ typeAsk }),
  setCallStatus: (status, initialLoginPause = false) => set((s) => {
    if (s.callStatus === status && s.initialLoginPause === initialLoginPause) return s;
    return {
      callStatus: status, initialLoginPause,
      callStatusAt: s.callStatus === status ? s.callStatusAt : Date.now(),
      manualPause: status === "ready" && s.callStatus === "paused" ? false : s.manualPause,
    };
  }),
  start: (userId, campaign) => set({ run: { userId, campaign, round: ++rounds, at: Date.now() }, startNote: null,
    engineShown: false, movedAway: false, callStatus: null, initialLoginPause: false, manualPause: false, callStatusAt: Date.now() }),
  restart: () => { useAssignedDialQueue.getState().pause("Line restarted. Review your queue before resuming."); set({ ...backToStart, startNote: null, callStatusAt: Date.now() }); },
  startNote: null,
  bounce: (startNote) => { useAssignedDialQueue.getState().pause("Line restarted. Review your queue before resuming."); set({ ...backToStart, startNote, callStatusAt: Date.now() }); },
  handOver: () => { useAssignedDialQueue.getState().pause("Line moved to another tab."); set({ run: null, posRunning: false, posOnly: false, typeAsk: null, engineShown: false, movedAway: true }); },
  setSlot: (slot) => set((s) => (s.slot === slot ? s : { slot, engineShown: slot ? s.engineShown : false })),
  showEngine: (engineShown) => set({ engineShown }),
  askHeadset: () => set((s) => ({ headsetAsk: s.headsetAsk + 1 })),
}));

/** The page the dialer lives on. */
export const DIALER_PATH = "/dashboard/dialer";
