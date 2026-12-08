import { useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { queryClient } from "@/lib/queryClient";
import {
  applyDoctorChatsUpdated,
  catchUpMessengerAfterReconnect,
  type DoctorChatsUpdatedPayload,
} from "@/lib/doctorChatsRealtime";
import { attachWebSocketHeartbeat } from "@/lib/webSocketHeartbeat";

const RECONNECT_MS = 2_000;

/** Personal channel for messenger chat list updates (doctors and patients). */
export function useDoctorChatsWs(enabled: boolean): void {
  const { isAuthenticated, user } = useAuth();

  useEffect(() => {
    if (!enabled || !isAuthenticated) return;

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let stopHeartbeat: (() => void) | null = null;
    let hasConnectedBefore = false;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    const clearHeartbeat = () => {
      stopHeartbeat?.();
      stopHeartbeat = null;
    };

    const connect = () => {
      if (disposed) return;
      const socket = new WebSocket(wsUrl);
      ws = socket;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        clearHeartbeat();
        stopHeartbeat = attachWebSocketHeartbeat(socket);
        if (hasConnectedBefore) {
          catchUpMessengerAfterReconnect(queryClient);
        }
        hasConnectedBefore = true;
      };

      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data as string) as {
            type?: string;
            payload?: DoctorChatsUpdatedPayload;
          };
          if (data.type !== "doctor_chats_updated" || !data.payload) return;
          applyDoctorChatsUpdated(queryClient, data.payload, user?.id);
        } catch {
          // ignore malformed ws payloads
        }
      };

      socket.onclose = () => {
        clearHeartbeat();
        if (ws === socket) ws = null;
        if (!disposed) {
          reconnectTimer = setTimeout(connect, RECONNECT_MS);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearHeartbeat();
      ws?.close();
      ws = null;
    };
  }, [enabled, isAuthenticated, user?.id]);
}
