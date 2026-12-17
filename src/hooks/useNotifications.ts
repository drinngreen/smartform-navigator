import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "./useAuth";
import { creaPromemoriaBozzeFir } from "@/lib/notificheBozzeFir";

let contatoreCanali = 0;

export interface Notification {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  reference_id: string | null;
  reference_type: string | null;
  is_read: boolean;
  created_at: string;
  app_context: string | null;
  tenant_id: string | null;
}

interface UseNotificationsOptions {
  /** Filter notifications by app context (e.g. 'global', 'multyproget', 'niyol', 'super') */
  appContext?: string;
  /** Filter notifications by tenant_id */
  tenantId?: string;
}

export function useNotifications(options?: UseNotificationsOptions) {
  const { user } = useAuth();
  // L'oggetto utente cambia a ogni rinnovo della sessione: le riletture dipendono solo dall'id.
  const userId = user?.id ?? null;
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const appContext = options?.appContext;
  const tenantId = options?.tenantId;

  const fetchNotifications = useCallback(async () => {
    if (!userId) return;
    let query = supabase
      .from("notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);

    // Filter by app context if provided
    if (appContext) {
      query = query.or(`app_context.eq.${appContext},app_context.is.null`);
    }

    // Filter by tenant if provided
    if (tenantId) {
      query = query.or(`tenant_id.eq.${tenantId},tenant_id.is.null`);
    }

    const { data, error } = await query;

    if (!error && data) {
      setNotifications(data as Notification[]);
      setUnreadCount(data.filter((n: any) => !n.is_read).length);
    }
    setLoading(false);
  }, [userId, appContext, tenantId]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Realtime subscription: più modifiche ravvicinate producono una sola rilettura.
  const canaleRef = useRef<string | null>(null);
  useEffect(() => {
    if (!userId) return;
    if (!canaleRef.current) canaleRef.current = `notifications-realtime-${++contatoreCanali}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(canaleRef.current)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "notifications",
        filter: `user_id=eq.${userId}`,
      }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { void fetchNotifications(); }, 1500);
      })
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [userId, fetchNotifications]);

  // Promemoria «FIR in bozza»: controllo limitato, al massimo ogni 30 minuti per utente.
  useEffect(() => {
    if (!userId) return;
    void creaPromemoriaBozzeFir(userId).catch(() => 0);
  }, [userId]);

  const markAsRead = useCallback(async (id: string) => {
    await supabase.from("notifications").update({ is_read: true }).eq("id", id);
    fetchNotifications();
  }, [fetchNotifications]);

  const markAllAsRead = useCallback(async () => {
    if (!user) return;
    let query = supabase.from("notifications").update({ is_read: true }).eq("user_id", user.id).eq("is_read", false);
    if (appContext) {
      query = query.or(`app_context.eq.${appContext},app_context.is.null`);
    }
    await query;
    fetchNotifications();
  }, [user, fetchNotifications, appContext]);

  const deleteNotification = useCallback(async (id: string) => {
    await supabase.from("notifications").delete().eq("id", id);
    fetchNotifications();
  }, [fetchNotifications]);

  return { notifications, unreadCount, loading, markAsRead, markAllAsRead, deleteNotification, refresh: fetchNotifications };
}
