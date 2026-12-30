import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { VeteransPickupReport } from "@/components/dialer/VeteransPickupReport";

it("shows attempt-based rates and switches between days, queues and hours", () => {
  render(<VeteransPickupReport waitsOverMinute={2} reports={{
    "2026-12-14": {
      day: "2026-12-14", total: { attempts: 100, live: 7, vm: 53 },
      hours: { "10:00": { attempts: 100, live: 7 } },
      queues: { GXAZVET: { attempts: 80, live: 4 }, GXILVET: { attempts: 20, live: 3 } },
    },
    "2026-12-13": {
      day: "2026-12-13", total: { attempts: 50, live: 4 }, hours: {}, queues: {},
    },
  }} />);
  expect(screen.getByText("7.0%")).toBeVisible();
  expect(screen.getByText("Ready 1 min+ now")).toBeVisible();
  const ranks = screen.getByLabelText("Rank by");
  fireEvent.change(ranks, { target: { value: "rate" } });
  const queueTable = screen.getByRole("table", { name: "Pickups by Veterans queue" });
  expect(within(queueTable).getAllByRole("row")[1]).toHaveTextContent("Illinois");
  fireEvent.change(screen.getByLabelText("Breakdown"), { target: { value: "hours" } });
  expect(within(screen.getByRole("table", { name: "Pickups by Phoenix hour" })).getByText("10:00")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: "1" } });
  expect(screen.getByText("8.0%")).toBeVisible();
});
