import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { conversationMessagesQueryKey } from "@/lib/conversationMessagesCache";

export type DoctorChatsUpdatedPayload = {
  timestamp: string | null;
  conversationId?: string | null;
};

type ChatListPage = {
  items?: Array<{ conversationId?: string; unreadCount?: number }>;
};

/** Unread badge from the chat-list cache, before opening the thread marks it read. */
export function conversationHasUnreadInChatList(
  queryClient: QueryClient,
  conversationId: string
): boolean {
  const entries = queryClient.getQueriesData<InfiniteData<ChatListPage>>({
    queryKey: ["/api/me/chats"],
  });
  for (const [, data] of entries) {
    if (!data?.pages) continue;
    for (const page of data.pages) {
      for (const item of page.items ?? []) {
        if (item.conversationId === conversationId && (item.unreadCount ?? 0) > 0) {
          return true;
        }
      }
    }
  }
  return false;
}

function invalidateChatLists(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["/api/me/chats"] });
  void queryClient.invalidateQueries({ queryKey: ["/api/me/chats/unread-summary"] });
}

/** Apply doctor_chats_updated WS payload (chat list, and the thread that changed). */
export function applyDoctorChatsUpdated(
  queryClient: QueryClient,
  payload: DoctorChatsUpdatedPayload,
  _currentUserId: string | undefined
): void {
  invalidateChatLists(queryClient);
  if (payload.conversationId) {
    void queryClient.invalidateQueries({
      queryKey: conversationMessagesQueryKey(payload.conversationId),
    });
  }
}

/** After the list socket drops, pull anything that arrived while it was down. */
export function catchUpMessengerAfterReconnect(queryClient: QueryClient): void {
  invalidateChatLists(queryClient);
  void queryClient.invalidateQueries({
    predicate: (query) =>
      Array.isArray(query.queryKey) &&
      query.queryKey[0] === "/api/conversations" &&
      query.queryKey[2] === "messages",
  });
}
