const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;

/** Keep a socket from going idle, and close it if the peer stops answering. */
export function attachWebSocketHeartbeat(ws: WebSocket): () => void {
  let pongTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPongTimer = () => {
    if (pongTimer) clearTimeout(pongTimer);
    pongTimer = null;
  };

  const onMessage = (event: MessageEvent) => {
    try {
      const data = JSON.parse(event.data as string) as { type?: string };
      if (data?.type !== "pong") return;
      clearPongTimer();
    } catch {
      // ignore malformed frames
    }
  };

  ws.addEventListener("message", onMessage);

  const pingTimer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "ping" }));
    clearPongTimer();
    pongTimer = setTimeout(() => {
      ws.close();
    }, PONG_TIMEOUT_MS);
  }, PING_INTERVAL_MS);

  return () => {
    clearInterval(pingTimer);
    clearPongTimer();
    ws.removeEventListener("message", onMessage);
  };
}
