import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { myNotificationsKey, useUnreadNotifications } from "@/hooks/useUnreadNotifications";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  channel: { on: vi.fn(), subscribe: vi.fn() },
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "viewer" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: mocks.from, channel: () => mocks.channel, removeChannel: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channel.on.mockReturnValue(mocks.channel);
  mocks.channel.subscribe.mockReturnValue(mocks.channel);
  mocks.from.mockImplementation((table: string) => {
    const rows = table === "notifications"
      ? [{ id: "a", title: "Training reminder", read_at: null }, { id: "b", title: "Completed", read_at: "2026-11-30" }, { id: "c", title: "Statement timeout", read_at: null }]
      : [{ id: "delivery", title: "Delivered to owner" }];
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      in: () => query,
      order: () => query,
      limit: async () => ({ data: rows, error: null }),
    };
    return query;
  });
});

function mount(adminInbox: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(() => useUnreadNotifications(adminInbox), { wrapper }) };
}

it("counts only unread agent-feed rows and fills the same cache the destination uses", async () => {
  const { client, result } = mount(false);
  await waitFor(() => expect(result.current).toBe(1));
  expect(mocks.from).toHaveBeenCalledWith("notifications");
  expect(mocks.from).not.toHaveBeenCalledWith("notification_log");
  expect(client.getQueryData(myNotificationsKey("viewer"))).toHaveLength(2);
});

it("keeps the delivery inbox and its realtime subscription for owner view", async () => {
  const { result } = mount(true);
  await waitFor(() => expect(result.current).toBe(1));
  expect(mocks.from).toHaveBeenCalledWith("notification_log");
  expect(mocks.from).not.toHaveBeenCalledWith("notifications");
  expect(mocks.channel.subscribe).toHaveBeenCalledOnce();
});
