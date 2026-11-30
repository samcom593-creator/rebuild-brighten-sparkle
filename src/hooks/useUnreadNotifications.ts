import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { filterActionableNotifications } from "@/lib/notificationFilters";

export type MyNotification = {
  id: string;
  title: string | null;
  body: string | null;
  type: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string | null;
  priority: string | null;
};

export const myNotificationsKey = (userId?: string) => ["my-notifications", userId] as const;

export function useMyNotifications(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: myNotificationsKey(user?.id),
    enabled: enabled && Boolean(user?.id),
    staleTime: 60_000,
    refetchInterval: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("notifications")
        .select("id,title,body,type,link,read_at,created_at,priority")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false })
        .limit(150);
      if (error) throw error;
      return filterActionableNotifications(data) as MyNotification[];
    },
  });
}

/** The bell matches the destination it opens. Admins keep the delivery inbox count. */
export function useUnreadNotifications(adminInbox: boolean) {
  const { user } = useAuth();
  const [count, setCount] = useState(0);
  const feed = useMyNotifications(!adminInbox);

  useEffect(() => {
    if (!adminInbox || !user?.id) {
      setCount(0);
      return;
    }

    let cancelled = false;

    const fetchCount = async () => {
      const { data, error } = await supabase
        .from("notification_log")
        .select("id, title, subject, body, message, error_message, notification_type, status")
        .eq("recipient_user_id", user.id)
        .is("opened_at", null)
        .in("status", ["sent", "delivered"])
        .limit(200);
      if (!cancelled && !error) setCount(filterActionableNotifications((data ?? []) as Record<string, unknown>[]).length);
    };

    fetchCount();

    const channel = supabase
      .channel(`unread-notifs-${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "notification_log",
          filter: `recipient_user_id=eq.${user.id}`,
        },
        () => fetchCount()
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [user?.id, adminInbox]);

  return adminInbox ? count : (feed.data ?? []).filter((row) => !row.read_at).length;
}
