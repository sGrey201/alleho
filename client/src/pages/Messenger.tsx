import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useMutation, useQuery, useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { useLocation, useRoute, Link, Redirect, useSearch } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { profileAvatarSrc } from "@/lib/utils";
import { messengerProfileReturnPath } from "@/lib/messengerPaths";
import { requestChatSearch } from "@/lib/chatOpenSearch";
import { Loader2, User, Users, Radio, Copy, Share2, Menu, X, Phone, Eye } from "lucide-react";
import ConversationChat from "@/components/ConversationChat";
import GroupOrChannelSettings from "@/components/GroupOrChannelSettings";
import PatientChatSettings from "@/components/PatientChatSettings";
import PostCommentsThread from "@/components/PostCommentsThread";
import Profile from "@/pages/Profile";
import ChatListMessagePreview from "@/components/ChatListMessagePreview";
import { normalizeMessengerListPreview } from "@shared/messengerMessagePreview";
import { RouteSeo } from "@/components/RouteSeo";
import { MessengerMenu } from "@/components/MessengerMenu";
import { ChannelSubscriptionsDialog } from "@/components/ChannelSubscriptionsDialog";
import {
  PwaInstallInstructionsSheet,
  type PwaInstallBrowser,
} from "@/components/PwaInstallInstructionsSheet";
import { isInstalledPwaSession } from "@/lib/isInstalledPwa";
import { pageMeta } from "@/lib/pageMeta";
import { apiRequest, fetchJson } from "@/lib/queryClient";
import { offlineMessengerQueryOptions } from "@/lib/offlineQueryOptions";
import { prefetchConversationOpen } from "@/lib/prefetchConversation";
import { useToast } from "@/hooks/use-toast";
import { useDoctorChatsWs } from "@/hooks/useDoctorChatsWs";
import { useAppShellTheme } from "@/hooks/useAppShellTheme";
import { performLogout } from "@/lib/logout";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import {
  readMessengerUiState,
  writeMessengerUiState,
  type MessengerFolder,
} from "@/lib/messengerUiState";

function formatChatTime(dateStr: string | null | undefined): string {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  const now = new Date();
  const today = now.toDateString() === d.toDateString();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  if (today) return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (d >= weekAgo) return d.toLocaleDateString("ru-RU", { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
  return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

export type ChatItem = {
  source: "conversation";
  folder: "personal" | "groups" | "channels";
  section?: "subscriptions" | "discover";
  dividerKey?: string;
  patientUserId?: string;
  patientName?: string;
  patientEmail?: string;
  lastMessageAt?: string | null;
  lastMessagePreview?: string | null;
  unreadCount?: number;
  chatKind?: "patient";
  conversationId?: string;
  type?: string;
  name?: string | null;
  avatarUrl?: string | null;
  otherParticipantName?: string;
  otherParticipantId?: string;
  participantCount?: number;
  myRole?: string;
  isMember?: boolean;
  lastVisitedAt?: string | null;
  hasActiveCall?: boolean;
};

type PaginatedChatsResponse = {
  items: ChatItem[];
  hasMore: boolean;
  nextOffset: number | null;
  total: number;
};

type MessengerUnreadSummary = {
  patients: number;
  doctors: number;
  groups: number;
  channels: number;
  inboxUnreadMessages: number;
};

export type MessengerSearchDoctor = {
  userId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  conversationId?: string;
};
export type MessengerSearchGroup = {
  id: string;
  name: string | null;
  avatarUrl?: string | null;
  participantCount: number;
  isMember: boolean;
  lastMessagePreview?: string | null;
  lastMessageAt?: string | null;
};
export type MessengerSearchChannel = {
  id: string;
  name: string | null;
  avatarUrl?: string | null;
  isMember: boolean;
  lastMessagePreview?: string | null;
  lastMessageAt?: string | null;
};
export type MessengerSearchPatient = {
  conversationId: string;
  name: string | null;
  avatarUrl?: string | null;
  patientUserId?: string | null;
  lastMessagePreview?: string | null;
  lastMessageAt?: string | null;
  unreadCount?: number;
};
export type MessengerSearchResults = {
  doctors: MessengerSearchDoctor[];
  groups: MessengerSearchGroup[];
  channels: MessengerSearchChannel[];
  patients?: MessengerSearchPatient[];
};

function chatInitial(label: string): string {
  return getPersonInitials(null, null, label);
}

function renderDiscoverSearchSubtitle(
  item: { isMember: boolean; lastMessagePreview?: string | null },
  memberFallback: string,
  nonMemberFallback: string,
) {
  if (!item.isMember) {
    return (
      <p className="text-[13px] text-muted-foreground truncate mt-0.5">{nonMemberFallback}</p>
    );
  }
  const rawMsgPreview = item.lastMessagePreview?.trim() ?? "";
  const displayMsgPreview = normalizeMessengerListPreview(rawMsgPreview);
  if (displayMsgPreview) {
    return <ChatListMessagePreview preview={rawMsgPreview} />;
  }
  return (
    <p className="text-[13px] text-muted-foreground truncate mt-0.5">{memberFallback}</p>
  );
}

const PENDING_PATIENT_INVITE_KEY = "hovial-pending-patient-invite";

type PendingPatientInvite = {
  inviteUrl: string;
  expiresAt: string | null;
  conversationId: string;
};

function readPendingPatientInvite(): PendingPatientInvite | null {
  try {
    const raw = sessionStorage.getItem(PENDING_PATIENT_INVITE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingPatientInvite;
    if (!parsed.inviteUrl || !parsed.conversationId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getChatListLabel(chat: ChatItem, isAdminUser: boolean): string {
  if (chat.type === "patient") {
    if (!isAdminUser) {
      return chat.name ?? chat.otherParticipantName ?? chat.patientName ?? t.chatWithDoctor;
    }
    return chat.name ?? chat.patientName ?? chat.patientEmail ?? t.patient;
  }
  if (chat.type === "direct") {
    return chat.otherParticipantName ?? t.chatWithDoctor;
  }
  return (
    chat.name ??
    (chat.type === "consilium"
      ? t.chatConsilium
      : chat.type === "channel"
        ? chat.myRole === "owner"
          ? t.channelOwn
          : t.channelSub
        : t.chatGroup)
  );
}

function getPersonInitials(
  firstName?: string | null,
  lastName?: string | null,
  fallbackLabel?: string | null,
): string {
  const fromNames = `${firstName?.trim()?.[0] ?? ""}${lastName?.trim()?.[0] ?? ""}`.toUpperCase();
  if (fromNames) return fromNames;
  if (fallbackLabel) {
    const parts = fallbackLabel.trim().split(/\s+/).filter(Boolean).slice(0, 2);
    const fromParts = parts.map((p) => p[0]?.toUpperCase() ?? "").join("");
    if (fromParts) return fromParts;
    const first = fallbackLabel.trim()[0];
    if (first) return first.toUpperCase();
  }
  return "?";
}

function ChatListAvatar({ chat, label }: { chat: ChatItem; label: string }) {
  const isPatientChat = chat.type === "patient";
  const useAvatar =
    isPatientChat ||
    chat.type === "group" ||
    chat.type === "channel" ||
    chat.type === "direct";

  if (useAvatar) {
    return (
      <Avatar className={cn("shrink-0", isPatientChat ? "size-[3.3rem]" : "size-11")}>
        <AvatarImage src={profileAvatarSrc(chat.avatarUrl, "avatar")} alt={label} />
        <AvatarFallback className={isPatientChat ? "text-sm font-semibold" : undefined}>
          {getPersonInitials(null, null, label)}
        </AvatarFallback>
      </Avatar>
    );
  }

  return (
    <div className="rounded-full bg-primary/10 flex shrink-0 items-center justify-center size-11 p-2.5">
      {chat.type === "channel" ? (
        <Radio className="h-5 w-5 text-primary" />
      ) : (
        <Users className="h-5 w-5 text-primary" />
      )}
    </div>
  );
}

const PAGE_SIZE = 20;

type MessengerFolderAction = {
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionPending?: boolean;
};

function MessengerFolderPanel({
  folder,
  isAdmin,
  variant,
  invitePending,
  createPending,
  onInvitePatient,
  onInviteHomeopath,
  onCreateGroup,
  onCreateChannel,
}: {
  folder: MessengerFolder;
  isAdmin: boolean;
  variant: "empty" | "footer";
  invitePending: boolean;
  createPending: boolean;
  onInvitePatient: () => void;
  onInviteHomeopath: () => void;
  onCreateGroup: () => void;
  onCreateChannel: () => void;
}) {
  let config: MessengerFolderAction | null = null;

  if (isAdmin) {
    if (folder === "patients") {
      config = {
        description: t.messengerEmptyPatientsDescription,
        actionLabel: t.messengerInvitePatient,
        onAction: onInvitePatient,
        actionPending: invitePending,
      };
    } else if (folder === "doctors") {
      config = {
        description: t.messengerEmptyDoctorsDescription,
        actionLabel: t.messengerInviteHomeopath,
        onAction: onInviteHomeopath,
        actionPending: invitePending,
      };
    } else if (folder === "groups") {
      config = {
        description: t.messengerEmptyGroupsDescription,
        actionLabel: t.createGroup,
        onAction: onCreateGroup,
        actionPending: createPending,
      };
    } else if (folder === "channels") {
      config = {
        description: t.messengerEmptyChannelsDescription,
        actionLabel: t.createChannel,
        onAction: onCreateChannel,
        actionPending: createPending,
      };
    }
  } else if (folder === "patients") {
    config = { description: t.messengerEmptyCommunityDescription };
  } else if (folder === "channels") {
    config = {
      description: t.messengerEmptyChannelsPatientDescription,
    };
  }

  if (!config) return null;

  if (variant === "empty") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center min-h-0 h-full">
        <p className="text-sm text-muted-foreground leading-relaxed max-w-[280px]">{config.description}</p>
        {config.actionLabel && config.onAction && (
          <Button
            type="button"
            className="mt-5"
            onClick={config.onAction}
            disabled={config.actionPending}
          >
            {config.actionPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {config.actionLabel}
          </Button>
        )}
      </div>
    );
  }

  if (!config.actionLabel || !config.onAction) return null;

  return (
    <div className="px-3 py-3 border-t border-border/50 bg-background shrink-0">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={config.onAction}
        disabled={config.actionPending}
      >
        {config.actionPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        {config.actionLabel}
      </Button>
    </div>
  );
}

const messengerFolderTabClass =
  "relative !flex w-full min-w-0 items-center justify-center rounded-none border-b-2 border-transparent bg-transparent px-0 py-2 text-sm font-medium text-muted-foreground shadow-none transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none";

const folderUnreadBadgeClass =
  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-blue-500 px-1.5 text-xs font-semibold leading-none text-white";

function FolderTabLabel({ label, unread }: { label: string; unread: number }) {
  return (
    <span className="flex min-w-0 items-center justify-center gap-1.5 px-1">
      <span className="truncate">{label}</span>
      {unread > 0 && <span className={folderUnreadBadgeClass}>{unread}</span>}
    </span>
  );
}

export default function Messenger() {
  const { isAuthenticated, isLoading: authLoading, isAdmin, isPlatformAdmin, helpAvailable, user } = useAuth();
  const [location, setLocation] = useLocation();
  const profileSearch = useSearch();
  const [, groupParams] = useRoute("/messenger/group/:conversationId");
  const [, channelParams] = useRoute("/messenger/channel/:conversationId");
  const [, directParams] = useRoute("/messenger/direct/:conversationId");
  const [, commentThreadParams] = useRoute("/messenger/channel/:conversationId/post/:messageId/comments");
  const [, groupSettingsParams] = useRoute("/messenger/group/:conversationId/settings");
  const [, channelSettingsParams] = useRoute("/messenger/channel/:conversationId/settings");
  const [, patientChatSettingsParams] = useRoute("/messenger/chat/:conversationId/settings");
  const [, patientChatParams] = useRoute("/messenger/chat/:conversationId");
  const [, profileUserParams] = useRoute("/messenger/profile/:userId");
  const [, ownProfileRoute] = useRoute("/messenger/profile");
  const profileUserId = profileUserParams?.userId;
  const isProfileOpen = !!ownProfileRoute || !!profileUserParams;
  const conversationId =
    commentThreadParams?.conversationId ||
    groupParams?.conversationId ||
    channelParams?.conversationId ||
    directParams?.conversationId ||
    patientChatSettingsParams?.conversationId ||
    patientChatParams?.conversationId ||
    groupSettingsParams?.conversationId ||
    channelSettingsParams?.conversationId;
  const threadMessageId = commentThreadParams?.messageId;
  const isGroupChat = !!groupParams?.conversationId;
  const isChannelChat = !!channelParams?.conversationId;
  const isDirectChat = !!directParams?.conversationId;
  const isPatientChatSettings = !!patientChatSettingsParams?.conversationId;
  const isPatientChat = !!patientChatParams?.conversationId && !isPatientChatSettings;
  const isCommentThread = !!commentThreadParams?.conversationId && !!commentThreadParams?.messageId;
  const isGroupSettings = !!groupSettingsParams?.conversationId;
  const isChannelSettings = !!channelSettingsParams?.conversationId;
  const [isMobileView, setIsMobileView] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 767px)").matches : false
  );
  const isMobileConversationOpen = (!!conversationId || isProfileOpen) && isMobileView;
  const isMessengerSettings =
    isGroupSettings || isChannelSettings || isPatientChatSettings;
  const useChatShell =
    isMobileConversationOpen && !isMessengerSettings;

  useAppShellTheme(useChatShell ? "chat" : "default");

  useEffect(() => {
    const isChatConversationOpen = !!conversationId && !isMessengerSettings;
    document.documentElement.classList.toggle("app-chat-conversation-open", isChatConversationOpen);
    return () => {
      document.documentElement.classList.remove("app-chat-conversation-open");
    };
  }, [conversationId, isMessengerSettings]);

  const isChatSelected = (chat: ChatItem) =>
    !!conversationId && !!chat.conversationId && chat.conversationId === conversationId;
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const { toast } = useToast();
  const qc = useQueryClient();

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearchQuery(searchQuery), 280);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia("(max-width: 767px)");
    const onChange = (event: MediaQueryListEvent) => setIsMobileView(event.matches);
    setIsMobileView(mediaQuery.matches);
    mediaQuery.addEventListener("change", onChange);
    return () => mediaQuery.removeEventListener("change", onChange);
  }, []);

  const isSearching = searchQuery.trim().length > 0;

  const [folder, setFolder] = useState<MessengerFolder>(
    () => readMessengerUiState()?.folder ?? "patients"
  );
  const [createConversationType, setCreateConversationType] = useState<"group" | "channel" | null>(null);
  const [createConversationName, setCreateConversationName] = useState("");
  const [patientInviteOpen, setPatientInviteOpen] = useState(false);
  const [patientInviteName, setPatientInviteName] = useState("");
  const [sendPatientGreeting, setSendPatientGreeting] = useState(true);
  const [patientGreetingEditorOpen, setPatientGreetingEditorOpen] = useState(false);
  const [patientGreeting, setPatientGreeting] = useState("");
  const [savedPatientGreeting, setSavedPatientGreeting] = useState("");
  const [patientQuestionnaireId, setPatientQuestionnaireId] = useState("none");
  const [inviteRolePickerOpen, setInviteRolePickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [channelSubscriptionsOpen, setChannelSubscriptionsOpen] = useState(false);
  const [pwaInstallBrowser, setPwaInstallBrowser] = useState<PwaInstallBrowser | null>(null);
  const showInstallButtons = isMobileView && !isInstalledPwaSession();
  const [inviteLinkData, setInviteLinkData] = useState<{
    open: boolean;
    inviteUrl: string;
    expiresAt: string | null;
    inviteType: "patient" | "homeopath" | null;
    conversationId?: string;
  }>({ open: false, inviteUrl: "", expiresAt: null, inviteType: null });

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const prevLocationRef = useRef(location);

  useEffect(() => {
    const pending = readPendingPatientInvite();
    if (!pending) return;
    if (!location.includes(pending.conversationId)) return;
    setInviteLinkData({
      open: true,
      inviteUrl: pending.inviteUrl,
      expiresAt: pending.expiresAt,
      inviteType: "patient",
      conversationId: pending.conversationId,
    });
  }, [location]);

  const activeFolder = isAdmin
    ? folder
    : folder === "channels"
      ? "channels"
      : "patients";
  const apiFolder =
    activeFolder === "doctors" || activeFolder === "patients"
      ? "personal"
      : activeFolder === "channels"
        ? "channels"
        : activeFolder;

  const {
    data: chatsPages,
    isPending: chatsPending,
    isFetching: chatsFetching,
    isError: chatsError,
    refetch: refetchChats,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery<PaginatedChatsResponse>({
    queryKey: ["/api/me/chats", apiFolder, activeFolder],
    queryFn: ({ pageParam = 0, signal }) =>
      fetchJson<PaginatedChatsResponse>(
        `/api/me/chats?folder=${apiFolder}&limit=${PAGE_SIZE}&offset=${pageParam}`,
        { signal },
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextOffset : undefined),
    enabled: isAuthenticated,
    ...offlineMessengerQueryOptions,
  });
  const chats = useMemo(() => chatsPages?.pages.flatMap((page) => page.items) ?? [], [chatsPages]);

  const { data: unreadSummary } = useQuery<MessengerUnreadSummary>({
    queryKey: ["/api/me/chats/unread-summary"],
    queryFn: ({ signal }) => fetchJson<MessengerUnreadSummary>("/api/me/chats/unread-summary", { signal }),
    enabled: isAuthenticated,
    ...offlineMessengerQueryOptions,
  });

  const unreadChatsByFolder = useMemo(() => {
    if (unreadSummary) {
      return unreadSummary;
    }
    const hasUnread = (chat: ChatItem) => (chat.unreadCount ?? 0) > 0;
    return {
      doctors: chats.filter((chat) => chat.source === "conversation" && chat.type === "direct" && hasUnread(chat)).length,
      patients: chats.filter((chat) => chat.type === "patient" && hasUnread(chat)).length,
      groups: chats.filter((chat) => chat.source === "conversation" && chat.type === "group" && hasUnread(chat)).length,
      channels: chats.filter((chat) => chat.source === "conversation" && chat.type === "channel" && hasUnread(chat)).length,
    };
  }, [chats, unreadSummary]);

  const { data: searchResults, isLoading: searchLoading, isError: searchError, refetch: refetchSearch } = useQuery<MessengerSearchResults>({
    queryKey: ["/api/messenger/search", debouncedSearchQuery, activeFolder],
    queryFn: async () => {
      const url = `/api/messenger/search?q=${encodeURIComponent(debouncedSearchQuery)}&folder=${encodeURIComponent(activeFolder)}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: isAuthenticated && isAdmin && debouncedSearchQuery.trim().length > 0,
  });

  const patientChannelSearchActive =
    isAuthenticated && !isAdmin && activeFolder === "channels" && debouncedSearchQuery.trim().length > 0;
  const patientChannelSearchDebouncing =
    !isAdmin &&
    activeFolder === "channels" &&
    isSearching &&
    searchQuery.trim().length > 0 &&
    searchQuery.trim() !== debouncedSearchQuery.trim();
  const {
    data: patientChannelSearchResults,
    isLoading: patientChannelSearchLoading,
    isFetching: patientChannelSearchFetching,
    isError: patientChannelSearchError,
    refetch: refetchPatientChannelSearch,
  } = useQuery<{ channels: MessengerSearchChannel[] }>({
    queryKey: ["/api/messenger/patient-channel-search", debouncedSearchQuery],
    queryFn: async () => {
      const url = `/api/messenger/patient-channel-search?q=${encodeURIComponent(debouncedSearchQuery)}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: patientChannelSearchActive,
  });

  const shouldValidateConversationRoute =
    isAuthenticated &&
    !!conversationId &&
    !isProfileOpen;
  const { isError: isConversationRouteInvalid } = useQuery({
    queryKey: ["/api/conversations", conversationId, "route-guard"],
    queryFn: async () => {
      const res = await fetch(`/api/conversations/${conversationId}`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: shouldValidateConversationRoute,
    retry: false,
  });

  useEffect(() => {
    if (!isConversationRouteInvalid) return;
    setLocation("/messenger");
  }, [isConversationRouteInvalid, setLocation]);

  useDoctorChatsWs(isAuthenticated);

  function filterChatsBySearch(items: ChatItem[], query: string, isAdminUser: boolean): ChatItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const words = q.split(/\s+/).filter(Boolean);
    return items.filter((chat) => {
      const searchable = getChatListLabel(chat, isAdminUser).toLowerCase();
      return words.every((w) => searchable.includes(w));
    });
  }

  function mapPatientSearchToChatItem(patient: MessengerSearchPatient): ChatItem {
    return {
      source: "conversation",
      folder: "personal",
      type: "patient",
      conversationId: patient.conversationId,
      name: patient.name ?? undefined,
      patientName: patient.name ?? undefined,
      patientUserId: patient.patientUserId ?? undefined,
      avatarUrl: patient.avatarUrl ?? null,
      lastMessageAt: patient.lastMessageAt ?? null,
      lastMessagePreview: patient.lastMessagePreview ?? null,
      unreadCount: patient.unreadCount ?? 0,
    };
  }

  function mapChannelSearchToChatItem(channel: MessengerSearchChannel): ChatItem {
    return {
      source: "conversation",
      folder: "channels",
      section: channel.isMember ? "subscriptions" : "discover",
      conversationId: channel.id,
      type: "channel",
      name: channel.name ?? undefined,
      avatarUrl: channel.avatarUrl ?? null,
      isMember: channel.isMember,
      lastMessageAt: channel.lastMessageAt ?? null,
      lastMessagePreview: channel.lastMessagePreview ?? null,
      unreadCount: 0,
    };
  }

  const chatsByFolder = useMemo(() => {
    if (!isAdmin) {
      if (activeFolder === "channels") {
        return chats.filter((chat) => chat.type === "channel" || chat.type === "divider");
      }
      return chats.filter((chat) => chat.type === "patient");
    }
    if (activeFolder === "patients") {
      return chats.filter((chat) => chat.type === "patient");
    }
    if (activeFolder === "doctors") {
      return chats.filter((chat) => chat.source === "conversation" && chat.type === "direct");
    }
    if (activeFolder === "channels") {
      return chats.filter((chat) => chat.type === "channel" || chat.type === "divider");
    }
    if (activeFolder === "groups") {
      return chats.filter((chat) => chat.type === "group" || chat.type === "divider");
    }
    return chats;
  }, [chats, activeFolder, isAdmin]);

  const searchFiltered =
    isSearching && searchQuery.trim()
      ? filterChatsBySearch(chatsByFolder, searchQuery, !!isAdmin)
      : [];
  const serverPatientChats =
    activeFolder === "patients" ? (searchResults?.patients ?? []).map(mapPatientSearchToChatItem) : [];
  const doctorSearchResults = activeFolder === "doctors" ? (searchResults?.doctors ?? []) : [];
  const groupSearchResults = activeFolder === "groups" ? (searchResults?.groups ?? []) : [];
  const channelSearchResults = activeFolder === "channels" ? (searchResults?.channels ?? []) : [];
  const showChannelDiscoverSection = activeFolder === "channels";
  // Channels are listed in the dedicated «Каналы» section — keep them out of «Чаты».
  const localSearchChats = showChannelDiscoverSection
    ? searchFiltered.filter((chat) => chat.type !== "channel")
    : searchFiltered;
  const seenSearchChatIds = new Set(
    localSearchChats.map((chat) => chat.conversationId).filter((id): id is string => !!id)
  );
  const searchChatResults = [
    ...localSearchChats,
    ...serverPatientChats.filter(
      (chat) => chat.conversationId && !seenSearchChatIds.has(chat.conversationId)
    ),
  ];
  const hasSearchResults =
    searchChatResults.length > 0 ||
    doctorSearchResults.length > 0 ||
    groupSearchResults.length > 0 ||
    channelSearchResults.length > 0;
  const noResultsByFolder =
    activeFolder === "doctors"
      ? "Врачи не найдены"
      : activeFolder === "patients"
        ? "Пациенты не найдены"
        : activeFolder === "groups"
          ? "Группы не найдены"
          : activeFolder === "channels"
            ? "Каналы не найдены"
            : t.noResults;
  const patientChannelLocalSearch = useMemo(() => {
    if (isAdmin || activeFolder !== "channels" || !searchQuery.trim()) return [];
    return filterChatsBySearch(
      chatsByFolder.filter((chat) => chat.type === "channel"),
      searchQuery,
      false,
    );
  }, [isAdmin, activeFolder, searchQuery, chatsByFolder]);

  const patientChannelSearchChats = useMemo(
    () => (patientChannelSearchResults?.channels ?? []).map(mapChannelSearchToChatItem),
    [patientChannelSearchResults]
  );

  const listToShow = useMemo(() => {
    if (!isSearching || !searchQuery.trim()) return chatsByFolder;
    if (!isAdmin && activeFolder === "channels") {
      const merged = new Map<string, ChatItem>();
      for (const chat of patientChannelLocalSearch) {
        if (chat.conversationId) merged.set(chat.conversationId, chat);
      }
      if (debouncedSearchQuery.trim() === searchQuery.trim()) {
        for (const chat of patientChannelSearchChats) {
          if (chat.conversationId) merged.set(chat.conversationId, chat);
        }
      }
      return Array.from(merged.values());
    }
    return filterChatsBySearch(chatsByFolder, searchQuery, false);
  }, [
    isSearching,
    searchQuery,
    debouncedSearchQuery,
    chatsByFolder,
    isAdmin,
    activeFolder,
    patientChannelLocalSearch,
    patientChannelSearchChats,
  ]);

  const listChats = useMemo(
    () => listToShow.filter((chat) => chat.type !== "divider"),
    [listToShow]
  );

  useEffect(() => {
    if (isSearching || !hasNextPage || isFetchingNextPage) return;
    const root = listScrollRef.current?.querySelector("[data-radix-scroll-area-viewport]");
    const target = loadMoreRef.current;
    if (!root || !target) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const [entry] = entries;
        if (entry.isIntersecting) fetchNextPage();
      },
      { root, rootMargin: "0px 0px 200px 0px", threshold: 0.1 }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [isSearching, hasNextPage, isFetchingNextPage, fetchNextPage, chats.length, folder]);

  useEffect(() => {
    if (!isAuthenticated || authLoading || isAdmin) return;
    if (folder !== "channels" && folder !== "patients") {
      setFolder("patients");
    }
  }, [isAuthenticated, authLoading, isAdmin, folder]);

  useEffect(() => {
    if (isPatientChat) setFolder("patients");
    else if (isDirectChat) setFolder("doctors");
    else if (isGroupChat || isGroupSettings) setFolder("groups");
    else if (isChannelChat || isChannelSettings || isCommentThread) setFolder("channels");
  }, [isPatientChat, isDirectChat, isGroupChat, isGroupSettings, isChannelChat, isChannelSettings, isCommentThread, isAdmin]);

  useEffect(() => {
    if (!isAuthenticated || authLoading) return;
    const effectiveFolder = isAdmin ? folder : folder === "channels" ? "channels" : "patients";
    writeMessengerUiState({ folder: effectiveFolder, path: location });
  }, [location, folder, isAuthenticated, authLoading, isAdmin]);

  useEffect(() => {
    const prev = prevLocationRef.current;
    prevLocationRef.current = location;
    if (!isAuthenticated || authLoading) return;
    if (location !== "/messenger") return;
    if (prev.startsWith("/messenger") && prev !== "/messenger") return;

    const saved = readMessengerUiState();
    if (isAdmin && saved?.folder) setFolder(saved.folder);
    if (saved?.path && saved.path !== "/messenger") {
      setLocation(saved.path);
    }
  }, [location, isAuthenticated, authLoading, isAdmin, setLocation]);

  const openDirectChat = async (params: { userId?: string; conversationId?: string }) => {
    let targetConversationId = params.conversationId;

    if (!targetConversationId && params.userId) {
      try {
        const res = await fetch(`/api/messenger/direct/${params.userId}`, { credentials: "include" });
        if (!res.ok) throw new Error(await res.text());
        const data = (await res.json()) as { conversationId: string };
        targetConversationId = data.conversationId;
      } catch (error) {
        toast({ title: t.error, description: t.somethingWrong, variant: "destructive" });
        return;
      }
    }

    if (!targetConversationId) {
      toast({ title: t.error, description: t.somethingWrong, variant: "destructive" });
      return;
    }

    setLocation(`/messenger/direct/${targetConversationId}`);
    setSearchQuery("");
  };

  const handleSelectChat = async (chat: ChatItem) => {
    if (chat.type === "patient" && chat.conversationId) {
      setFolder("patients");
      setLocation(`/messenger/chat/${chat.conversationId}`);
      return;
    }
    if (chat.type === "direct") {
      setFolder("doctors");
      await openDirectChat({ userId: chat.otherParticipantId, conversationId: chat.conversationId });
      return;
    }
    if (chat.conversationId) {
      if (chat.type === "group") {
        setFolder("groups");
        setLocation(`/messenger/group/${chat.conversationId}`);
      } else if (chat.type === "channel") {
        setFolder("channels");
        setLocation(`/messenger/channel/${chat.conversationId}`);
      } else {
        setFolder("channels");
        setLocation(`/messenger/channel/${chat.conversationId}`);
      }
    }
  };

  const handleSelectDoctor = (doctor: MessengerSearchDoctor) => {
    setSearchQuery("");
    setFolder("doctors");
    void openDirectChat({ userId: doctor.userId, conversationId: doctor.conversationId });
  };

  const handleSelectGroup = (group: MessengerSearchGroup) => {
    setSearchQuery("");
    setFolder("groups");
    setLocation(`/messenger/group/${group.id}`);
  };

  const createInviteLinkMutation = useMutation({
    mutationFn: async (inviteType: "patient" | "homeopath") => {
      const res = await apiRequest("POST", "/api/invites", { inviteType });
      return res.json() as Promise<{
        inviteUrl: string;
        expiresAt: string | null;
        inviteType: "patient" | "homeopath";
      }>;
    },
    onSuccess: (data) => {
      setInviteRolePickerOpen(false);
      setInviteLinkData({
        open: true,
        inviteUrl: data.inviteUrl,
        expiresAt: data.expiresAt,
        inviteType: data.inviteType,
      });
    },
    onError: (error: Error) => {
      const msg = error?.message || "";
      if (msg.includes("409")) {
        toast({ title: t.inviteUserExists, variant: "destructive" });
      } else {
        toast({ title: t.inviteError, variant: "destructive" });
      }
    },
  });

  const { data: patientInvitePrefs } = useQuery<{
    greeting: string;
    lastQuestionnaireTemplateId: string | null;
  }>({
    queryKey: ["/api/me/patient-invite-prefs"],
    enabled: isAdmin && patientInviteOpen,
  });

  const { data: patientQuestionnaireTemplates } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["/api/questionnaire-templates", "summary"],
    enabled: isAdmin && patientInviteOpen,
  });

  const appliedInvitePrefs = useRef(false);
  const questionnaireChoiceTouched = useRef(false);

  useEffect(() => {
    if (!patientInviteOpen) {
      appliedInvitePrefs.current = false;
      questionnaireChoiceTouched.current = false;
      return;
    }
    if (!patientInvitePrefs || appliedInvitePrefs.current) return;
    appliedInvitePrefs.current = true;
    setSendPatientGreeting(true);
    setPatientGreeting(patientInvitePrefs.greeting);
    setSavedPatientGreeting(patientInvitePrefs.greeting);
  }, [patientInviteOpen, patientInvitePrefs]);

  useEffect(() => {
    if (
      !patientInviteOpen ||
      !patientInvitePrefs ||
      !patientQuestionnaireTemplates ||
      questionnaireChoiceTouched.current
    ) {
      return;
    }
    const lastId = patientInvitePrefs.lastQuestionnaireTemplateId;
    setPatientQuestionnaireId(
      lastId && patientQuestionnaireTemplates.some((tpl) => tpl.id === lastId) ? lastId : "none"
    );
  }, [patientInviteOpen, patientInvitePrefs, patientQuestionnaireTemplates]);

  const openPatientInviteDialog = useCallback(() => {
    setInviteRolePickerOpen(false);
    setPatientInviteName("");
    setSendPatientGreeting(true);
    setPatientGreetingEditorOpen(false);
    setPatientInviteOpen(true);
  }, []);

  const savePatientGreetingMutation = useMutation({
    mutationFn: async (greeting: string) => {
      const res = await apiRequest("PUT", "/api/me/patient-invite-greeting", {
        greeting: greeting.trim(),
      });
      return res.json() as Promise<{ greeting: string }>;
    },
    onSuccess: (data) => {
      setPatientGreeting(data.greeting);
      setSavedPatientGreeting(data.greeting);
      qc.setQueryData(
        ["/api/me/patient-invite-prefs"],
        (prev: { greeting: string; lastQuestionnaireTemplateId: string | null } | undefined) => ({
          greeting: data.greeting,
          lastQuestionnaireTemplateId: prev?.lastQuestionnaireTemplateId ?? null,
        })
      );
      toast({ title: t.patientInviteGreetingSaved });
    },
    onError: () => {
      toast({ title: t.inviteError, variant: "destructive" });
    },
  });

  const submitPatientInvite = () => {
    const patientName = patientInviteName.trim();
    if (!patientName || createPatientInviteMutation.isPending) return;
    createPatientInviteMutation.mutate({
      patientName,
      sendGreeting: sendPatientGreeting,
      greeting: patientGreeting,
      questionnaireTemplateId: patientQuestionnaireId === "none" ? null : patientQuestionnaireId,
    });
  };

  const createPatientInviteMutation = useMutation({
    mutationFn: async (payload: {
      patientName: string;
      sendGreeting: boolean;
      greeting: string;
      questionnaireTemplateId: string | null;
    }) => {
      const res = await apiRequest("POST", "/api/patient-invites", {
        patientName: payload.patientName.trim(),
        sendGreeting: payload.sendGreeting,
        greeting: payload.sendGreeting ? payload.greeting.trim() : undefined,
        questionnaireTemplateId: payload.questionnaireTemplateId,
      });
      return res.json() as Promise<{
        inviteUrl: string;
        expiresAt: string | null;
        conversationId: string;
        inviteType: "patient";
      }>;
    },
    onSuccess: (data, variables) => {
      sessionStorage.setItem(
        PENDING_PATIENT_INVITE_KEY,
        JSON.stringify({
          inviteUrl: data.inviteUrl,
          expiresAt: data.expiresAt,
          conversationId: data.conversationId,
        } satisfies PendingPatientInvite)
      );
      setPatientInviteOpen(false);
      setPatientInviteName("");
      if (variables.questionnaireTemplateId) {
        qc.setQueryData(
          ["/api/me/patient-invite-prefs"],
          (prev: { greeting: string; lastQuestionnaireTemplateId: string | null } | undefined) =>
            prev
              ? { ...prev, lastQuestionnaireTemplateId: variables.questionnaireTemplateId }
              : prev
        );
      }
      setFolder("patients");
      qc.invalidateQueries({ queryKey: ["/api/me/chats"] });
      setInviteLinkData({
        open: true,
        inviteUrl: data.inviteUrl,
        expiresAt: data.expiresAt,
        inviteType: "patient",
        conversationId: data.conversationId,
      });
      setLocation(`/messenger/chat/${data.conversationId}`);
    },
    onError: () => {
      toast({ title: t.inviteError, variant: "destructive" });
    },
  });

  const createConversationMutation = useMutation({
    mutationFn: async (payload: { type: "group" | "channel"; name: string }) => {
      if (!isAdmin) {
        throw new Error("Forbidden");
      }
      const res = await apiRequest("POST", "/api/conversations", {
        type: payload.type,
        name: payload.name.trim(),
      });
      return (await res.json()) as { id: string };
    },
    onSuccess: (data, variables) => {
      qc.invalidateQueries({ queryKey: ["/api/me/chats"] });
      setCreateConversationType(null);
      setCreateConversationName("");
      setFolder(variables.type === "channel" ? "channels" : "groups");
      setLocation(variables.type === "channel" ? `/messenger/channel/${data.id}` : `/messenger/group/${data.id}`);
    },
    onError: () => {
      toast({ title: t.messengerCreateFailed, variant: "destructive" });
    },
  });

  const openHelpMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/messenger/help", {});
      return (await res.json()) as { conversationId: string; created: boolean };
    },
    onSuccess: async (data) => {
      await qc.invalidateQueries({ queryKey: ["/api/me/chats"] });
      setFolder("doctors");
      setLocation(`/messenger/direct/${data.conversationId}`);
    },
    onError: () => {
      toast({ title: t.messengerHelpError, variant: "destructive" });
    },
  });

  const handleSelectChannel = (channel: MessengerSearchChannel) => {
    setFolder("channels");
    setLocation(`/messenger/channel/${channel.id}`);
  };

  if (authLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className={cn("messenger-shell", !isMobileConversationOpen && "messenger-shell--list")}>
      <RouteSeo {...pageMeta.messenger} />
      <div
        className={cn(
          "messenger-sidebar border-b md:border-b-0 bg-background",
          isMobileConversationOpen && "messenger-sidebar--hidden",
        )}
      >
        <Tabs
          value={activeFolder}
          onValueChange={(v) => {
            setFolder(v as typeof folder);
          }}
          className="messenger-sidebar-tabs bg-gray-50"
        >
          <div className="messenger-chrome flex items-center gap-2 shrink-0 border-b border-border/60 bg-background px-3 py-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label={menuOpen ? t.cancel : t.menu}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
            <div className="relative flex-1 min-w-0">
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => {
                  if (menuOpen) setMenuOpen(false);
                }}
                placeholder={
                  isAdmin
                    ? t.searchMessengerPlaceholder
                    : activeFolder === "channels"
                      ? t.searchPatientChannelsPlaceholder
                      : t.searchPatientChatsPlaceholder
                }
                className="h-9 pr-9"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  aria-label={t.clear}
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center h-7 w-7 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
          <div className="messenger-sidebar-main">
          {menuOpen && (
            <div className="messenger-menu-layer">
              <MessengerMenu
                isAdmin={!!isAdmin}
                isPlatformAdmin={!!isPlatformAdmin}
                helpAvailable={!!helpAvailable}
                helpPending={openHelpMutation.isPending}
                showInstallButtons={showInstallButtons}
                onInstallSafari={() => setPwaInstallBrowser("safari")}
                onInstallChrome={() => setPwaInstallBrowser("chrome")}
                onInstallYandex={() => setPwaInstallBrowser("yandex")}
                onLogout={performLogout}
                onInvite={openPatientInviteDialog}
                onCreateGroup={() => {
                  setCreateConversationName("");
                  setCreateConversationType("group");
                }}
                onCreateChannel={() => {
                  setCreateConversationName("");
                  setCreateConversationType("channel");
                }}
                onHelp={() => openHelpMutation.mutate()}
                onClose={() => setMenuOpen(false)}
              />
            </div>
          )}
          {isAdmin && (
          <div className="messenger-chrome mt-2 mx-3 md:mt-0 md:mx-0 flex items-center shrink-0 z-10 md:border-b pt-1.5 pb-1 md:pt-0 md:pb-0">
            <div className="flex-1 min-w-0 rounded-2xl md:rounded-none shadow-md md:shadow-none bg-background px-1.5 md:px-0">
              <TabsList className="!grid h-10 w-full grid-cols-4 gap-0 rounded-none border-0 border-b border-border bg-transparent p-0">
                <TabsTrigger value="patients" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderPatients} unread={unreadChatsByFolder.patients} />
                </TabsTrigger>
                <TabsTrigger value="doctors" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderCommunity} unread={unreadChatsByFolder.doctors} />
                </TabsTrigger>
                <TabsTrigger value="groups" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderGroups} unread={unreadChatsByFolder.groups} />
                </TabsTrigger>
                <TabsTrigger value="channels" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderChannels} unread={unreadChatsByFolder.channels} />
                </TabsTrigger>
              </TabsList>
            </div>
          </div>
          )}
          {!isAdmin && (
          <div className="messenger-chrome mt-2 mx-3 md:mt-0 md:mx-0 flex items-center shrink-0 z-10 md:border-b pt-1.5 pb-1 md:pt-0 md:pb-0">
            <div className="flex-1 min-w-0 rounded-2xl md:rounded-none shadow-md md:shadow-none bg-background px-1.5 md:px-0">
              <TabsList className="!grid h-10 w-full grid-cols-2 gap-0 rounded-none border-0 border-b border-border bg-transparent p-0">
                <TabsTrigger value="patients" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderPatients} unread={unreadChatsByFolder.patients} />
                </TabsTrigger>
                <TabsTrigger value="channels" className={messengerFolderTabClass}>
                  <FolderTabLabel label={t.folderChannels} unread={unreadChatsByFolder.channels} />
                </TabsTrigger>
              </TabsList>
            </div>
          </div>
          )}
          <TabsContent
            value={activeFolder}
            className="messenger-sidebar-panel bg-background"
          >
            <div className="messenger-sidebar-panel-inner">
            {isSearching && isAdmin ? (
              searchLoading && !searchResults ? (
                <div className="flex flex-1 items-center justify-center p-4 min-h-0">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              ) : searchError ? (
                <div className="flex flex-1 flex-col items-center justify-center p-4 min-h-0 text-center">
                  <p className="text-sm text-muted-foreground mb-2">{t.searchError}</p>
                  <Button variant="outline" size="sm" onClick={() => refetchSearch()}>
                    {t.retry}
                  </Button>
                </div>
              ) : (
                <ScrollArea className="messenger-sidebar-scroll">
                  <div className="pt-1 pb-2">
                    {searchChatResults.length > 0 && (
                      <section className="mb-2">
                        <p className="px-3 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          {t.chatsTab}
                        </p>
                        {searchChatResults.map((chat) => {
                          const isSelected = isChatSelected(chat);
                          const label = getChatListLabel(chat, !!isAdmin);
                          const badge =
                            chat.type === "patient"
                              ? isAdmin
                                ? t.chatWithPatient
                                : (chat.otherParticipantName ?? t.chatWithDoctor)
                              : chat.type === "direct"
                                ? t.chatWithHomeopath
                                : chat.type === "consilium"
                                  ? t.chatConsilium
                                  : chat.type === "channel"
                                    ? (chat.myRole === "owner" ? t.channelOwn : t.channelSub)
                                    : t.chatGroup;
                          const isPatientRow = chat.type === "patient";
                          const rawMsgPreview = chat.lastMessagePreview?.trim() ?? "";
                          const displayMsgPreview = normalizeMessengerListPreview(rawMsgPreview);
                          const hasMsgPreview = !!displayMsgPreview;
                          const alignTop = isPatientRow || hasMsgPreview;
                          return (
                            <button
                              key={chat.conversationId ?? `${chat.type}-${chat.otherParticipantId ?? ""}`}
                              type="button"
                              onPointerDown={() => {
                                if (chat.conversationId) prefetchConversationOpen(chat.conversationId);
                              }}
                              onClick={() => {
                                if (chat.type === "channel" && chat.conversationId) {
                                  handleSelectChannel({
                                    id: chat.conversationId,
                                    name: chat.name ?? null,
                                    avatarUrl: chat.avatarUrl ?? null,
                                    isMember: chat.isMember ?? true,
                                  });
                                  return;
                                }
                                void handleSelectChat(chat);
                              }}
                              className={cn(
                                "w-full min-w-0 flex gap-2.5 px-3 py-2 text-left border-b border-border/50 hover:bg-muted/40 active:bg-muted/60 overflow-hidden",
                                alignTop ? "items-start" : "items-center",
                                isSelected ? "bg-muted/70" : "bg-background"
                              )}
                            >
                              <ChatListAvatar chat={chat} label={label} />
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold text-foreground truncate">{label}</p>
                                {hasMsgPreview ? (
                                  <ChatListMessagePreview preview={rawMsgPreview} multiline={alignTop} />
                                ) : (
                                  <p className="text-[13px] text-muted-foreground truncate mt-0.5">{badge}</p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </section>
                    )}
                    {doctorSearchResults.length > 0 && (
                      <section className="mb-2">
                        <p className="px-3 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          {t.searchDoctors}
                        </p>
                        {doctorSearchResults.map((doctor) => {
                          const name = [doctor.firstName, doctor.lastName].filter(Boolean).join(" ") || doctor.email || t.chatWithDoctor;
                          return (
                            <button
                              key={doctor.userId}
                              type="button"
                              onPointerDown={() => {
                                if (doctor.conversationId) prefetchConversationOpen(doctor.conversationId);
                              }}
                              onClick={() => handleSelectDoctor(doctor)}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-left border-b border-border/50 hover:bg-muted/40 active:bg-muted/60 bg-background"
                            >
                              <div className="rounded-full bg-primary/10 p-2.5 shrink-0 size-11 flex items-center justify-center">
                                <User className="h-5 w-5 text-primary" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold text-foreground truncate">{name}</p>
                                <p className="text-[13px] text-muted-foreground truncate mt-0.5">
                                  {doctor.conversationId ? t.chatsTab : t.actionWrite}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                      </section>
                    )}
                    {groupSearchResults.length > 0 && (
                      <section className="mb-2">
                        <p className="px-3 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          {t.searchGroups}
                        </p>
                        {groupSearchResults.map((group) => (
                          <button
                            key={group.id}
                            type="button"
                            onPointerDown={() => prefetchConversationOpen(group.id)}
                            onClick={() => handleSelectGroup(group)}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-left border-b border-border/50 hover:bg-muted/40 active:bg-muted/60 bg-background"
                          >
                            <Avatar className="shrink-0 size-11">
                              <AvatarImage src={profileAvatarSrc(group.avatarUrl, "avatar")} />
                              <AvatarFallback>{chatInitial(group.name || t.chatGroup)}</AvatarFallback>
                            </Avatar>
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold text-foreground truncate">{group.name || t.chatGroup}</p>
                              {renderDiscoverSearchSubtitle(group, t.chatGroup, t.actionJoinGroup)}
                            </div>
                          </button>
                        ))}
                      </section>
                    )}
                    {channelSearchResults.length > 0 && (
                      <section className="mb-2">
                        <p className="px-3 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          {t.searchChannels}
                        </p>
                        {channelSearchResults.map((channel) => (
                          <button
                            key={channel.id}
                            type="button"
                            onPointerDown={() => prefetchConversationOpen(channel.id)}
                            onClick={() => handleSelectChannel(channel)}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-left border-b border-border/50 hover:bg-muted/40 active:bg-muted/60 bg-background"
                          >
                            <Avatar className="shrink-0 size-11">
                              <AvatarImage src={profileAvatarSrc(channel.avatarUrl, "avatar")} />
                              <AvatarFallback>{chatInitial(channel.name || t.channelSub)}</AvatarFallback>
                            </Avatar>
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold text-foreground truncate">{channel.name || t.channelSub}</p>
                              {renderDiscoverSearchSubtitle(channel, t.channelSub, t.actionSubscribe)}
                            </div>
                          </button>
                        ))}
                      </section>
                    )}
                    {isSearching && !searchLoading && searchResults && !hasSearchResults && (
                      <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                        {debouncedSearchQuery.trim() ? noResultsByFolder : t.searchEmptyHint}
                      </p>
                    )}
                  </div>
                </ScrollArea>
              )
            ) : (patientChannelSearchDebouncing && patientChannelLocalSearch.length === 0) ||
              (patientChannelSearchActive && patientChannelSearchFetching && listChats.length === 0) ? (
              <div className="flex flex-1 items-center justify-center p-4 min-h-0">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : patientChannelSearchError && patientChannelSearchActive ? (
              <div className="flex flex-1 flex-col items-center justify-center p-4 min-h-0 text-center">
                <p className="text-sm text-muted-foreground mb-2">{t.searchError}</p>
                <Button variant="outline" size="sm" onClick={() => refetchPatientChannelSearch()}>
                  {t.retry}
                </Button>
              </div>
            ) : listChats.length === 0 && (chatsError ? chatsFetching : chatsPending) ? (
              <div className="flex flex-1 items-center justify-center p-4 min-h-0">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : chatsError && listChats.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center p-4 min-h-0 text-center">
                <p className="text-sm text-muted-foreground mb-2">{t.chatsLoadError}</p>
                <Button variant="outline" size="sm" onClick={() => void refetchChats()}>
                  {t.retry}
                </Button>
              </div>
            ) : (
              <ScrollArea ref={listScrollRef} className="messenger-sidebar-scroll">
                <div className="flex min-h-full min-w-0 w-full flex-col pt-1">
                  {listChats.length === 0 ? (
                    isSearching ? (
                      <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                        {!isAdmin && activeFolder === "channels"
                          ? t.searchPatientChannelsNotFound
                          : !isAdmin
                            ? t.searchPatientChatsNotFound
                            : t.noResults}
                      </p>
                    ) : (
                    <MessengerFolderPanel
                      folder={activeFolder}
                      isAdmin={!!isAdmin}
                      variant="empty"
                      invitePending={createPatientInviteMutation.isPending || createInviteLinkMutation.isPending}
                      createPending={createConversationMutation.isPending}
                      onInvitePatient={openPatientInviteDialog}
                      onInviteHomeopath={() => createInviteLinkMutation.mutate("homeopath")}
                      onCreateGroup={() => {
                        setCreateConversationName("");
                        setCreateConversationType("group");
                      }}
                      onCreateChannel={() => {
                        setCreateConversationName("");
                        setCreateConversationType("channel");
                      }}
                    />
                    )
                  ) : (
                    <>
                      {listToShow.map((chat) => {
                    if (chat.type === "divider") {
                      const isGroupsDivider = chat.dividerKey === "groups-split";
                      return (
                        <div
                          key={chat.dividerKey ?? "channels-split"}
                          className="px-3 py-2 text-center text-xs text-muted-foreground border-y border-border/60 bg-muted/20"
                        >
                          {isGroupsDivider ? (
                            <>
                              <span>{t.groupMyDivider}</span>
                              <span className="mx-1.5">|</span>
                              <span>{t.groupPublicDivider}</span>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="underline-offset-2 hover:text-foreground hover:underline"
                                onClick={() => setChannelSubscriptionsOpen(true)}
                              >
                                {t.channelSubscriptionsDivider}
                              </button>
                              <span className="mx-1.5">|</span>
                              <span>{t.channelAllDivider}</span>
                            </>
                          )}
                        </div>
                      );
                    }
                    const isSelected = isChatSelected(chat);
                    const label = getChatListLabel(chat, !!isAdmin);
                    const isDiscoverChannel =
                      chat.type === "channel" && (chat.section === "discover" || chat.isMember === false);
                    const isDiscoverGroup =
                      chat.type === "group" && (chat.section === "discover" || chat.isMember === false);
                    const badge =
                      chat.type === "patient"
                        ? isAdmin
                          ? t.chatWithPatient
                          : (chat.otherParticipantName ?? t.chatWithDoctor)
                        : chat.type === "direct"
                          ? t.chatWithHomeopath
                          : chat.type === "consilium"
                            ? t.chatConsilium
                            : chat.type === "channel"
                              ? isDiscoverChannel && !chat.isMember
                                ? t.actionSubscribe
                                : chat.myRole === "owner"
                                  ? t.channelOwn
                                  : t.channelSub
                              : chat.type === "group"
                                ? isDiscoverGroup && !chat.isMember
                                  ? t.actionJoinGroup
                                  : t.chatGroup
                                : t.chatGroup;
                    const isPatientRow = chat.type === "patient";
                    const rawMsgPreview = chat.lastMessagePreview?.trim() ?? "";
                    const displayMsgPreview = normalizeMessengerListPreview(rawMsgPreview);
                    const hasMsgPreview = !!displayMsgPreview;
                    const alignTop = isPatientRow || hasMsgPreview;
                    return (
                      <button
                        key={chat.conversationId ?? `${chat.type}-${chat.otherParticipantId ?? ""}`}
                        type="button"
                        onPointerDown={() => {
                          if (chat.conversationId) prefetchConversationOpen(chat.conversationId);
                        }}
                        onClick={() => {
                          if (chat.type === "channel" && chat.conversationId) {
                            handleSelectChannel({
                              id: chat.conversationId,
                              name: chat.name ?? null,
                              avatarUrl: chat.avatarUrl ?? null,
                              isMember: chat.isMember ?? chat.section !== "discover",
                            });
                            return;
                          }
                          if (chat.type === "group" && chat.conversationId) {
                            handleSelectGroup({
                              id: chat.conversationId,
                              name: chat.name ?? null,
                              avatarUrl: chat.avatarUrl ?? null,
                              participantCount: chat.participantCount ?? 0,
                              isMember: chat.isMember ?? chat.section !== "discover",
                            });
                            return;
                          }
                          void handleSelectChat(chat);
                        }}
                        className={cn(
                          "w-full min-w-0 flex gap-2.5 px-3 py-2 text-left border-b border-border/50 hover:bg-muted/40 active:bg-muted/60 overflow-hidden",
                          alignTop ? "items-start" : "items-center",
                          isSelected ? "bg-muted/70" : "bg-background"
                        )}
                      >
                        <ChatListAvatar chat={chat} label={label} />
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold text-foreground truncate">{label}</p>
                          {hasMsgPreview ? (
                            <ChatListMessagePreview preview={rawMsgPreview} multiline={alignTop} />
                          ) : (
                            <p className="text-[13px] text-muted-foreground truncate mt-0.5">{badge}</p>
                          )}
                        </div>
                        <div className={cn("shrink-0 flex flex-col items-end gap-0.5", alignTop && "pt-0.5")}>
                          {chat.lastMessageAt && (
                            <span className="text-xs text-muted-foreground">{formatChatTime(chat.lastMessageAt)}</span>
                          )}
                          {chat.hasActiveCall && (
                            <span
                              className="flex h-5 w-5 items-center justify-center rounded-full bg-green-600 text-white"
                              title={t.voiceCallOngoing}
                              data-testid="chat-list-active-call"
                            >
                              <Phone className="h-3 w-3 animate-pulse" />
                            </span>
                          )}
                          {chat.unreadCount != null && chat.unreadCount > 0 && (
                            <span className="rounded-full bg-primary text-primary-foreground text-xs font-medium min-w-5 h-5 flex items-center justify-center px-1.5">
                              {chat.unreadCount}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {!isSearching && hasNextPage && <div ref={loadMoreRef} className="h-4" />}
                  {!isSearching && isFetchingNextPage && (
                    <div className="flex items-center justify-center py-3">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                    </div>
                  )}
                  {isAdmin && (
                    <MessengerFolderPanel
                      folder={activeFolder}
                      isAdmin
                      variant="footer"
                      invitePending={createPatientInviteMutation.isPending || createInviteLinkMutation.isPending}
                      createPending={createConversationMutation.isPending}
                      onInvitePatient={openPatientInviteDialog}
                      onInviteHomeopath={() => createInviteLinkMutation.mutate("homeopath")}
                      onCreateGroup={() => {
                        setCreateConversationName("");
                        setCreateConversationType("group");
                      }}
                      onCreateChannel={() => {
                        setCreateConversationName("");
                        setCreateConversationType("channel");
                      }}
                    />
                  )}
                    </>
                  )}
                </div>
              </ScrollArea>
            )}
            </div>
          </TabsContent>
          </div>
        </Tabs>
      </div>

      <div className="messenger-main flex flex-1 flex-col min-h-0 bg-muted/20">
        {isProfileOpen ? (
          <div className="app-profile-panel-scroll flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <Profile
              embedded={!isMobileView}
              profileUserId={profileUserId}
              onBack={() => setLocation(messengerProfileReturnPath(profileSearch))}
            />
          </div>
        ) : (isGroupSettings || isChannelSettings) && conversationId ? (
          <div className="flex-1 flex flex-col min-h-0">
            <GroupOrChannelSettings
              conversationId={conversationId}
              mode={isGroupSettings ? "group" : "channel"}
              currentUserId={user?.id}
              onBack={() => setLocation(isGroupSettings ? `/messenger/group/${conversationId}` : `/messenger/channel/${conversationId}`)}
              onOpenSearch={() => {
                requestChatSearch(conversationId);
                setLocation(
                  isGroupSettings
                    ? `/messenger/group/${conversationId}`
                    : `/messenger/channel/${conversationId}`
                );
              }}
            />
          </div>
        ) : isPatientChatSettings && conversationId ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <PatientChatSettings
              conversationId={conversationId}
              onBack={() => setLocation(`/messenger/chat/${conversationId}`)}
              onOpenSearch={() => {
                requestChatSearch(conversationId);
                setLocation(`/messenger/chat/${conversationId}`);
              }}
            />
          </div>
        ) : isCommentThread && conversationId && threadMessageId ? (
          <div className="flex-1 flex flex-col min-h-0 chat-panel-bg">
            <PostCommentsThread
              conversationId={conversationId}
              messageId={threadMessageId}
              currentUserId={user?.id}
              onBack={() => setLocation(`/messenger/channel/${conversationId}`)}
            />
          </div>
        ) : conversationId ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden chat-panel-bg">
            <ConversationChat
              conversationId={conversationId}
              onBack={() => setLocation("/messenger")}
              onTitleClick={() => {
                if (isGroupChat) setLocation(`/messenger/group/${conversationId}/settings`);
                if (isChannelChat) setLocation(`/messenger/channel/${conversationId}/settings`);
                if (isPatientChat) setLocation(`/messenger/chat/${conversationId}/settings`);
              }}
            />
          </div>
        ) : null}

      </div>

      <Dialog open={inviteRolePickerOpen} onOpenChange={setInviteRolePickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.inviteChooseRoleTitle}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{t.inviteChooseRoleHint}</p>
          <DialogFooter className="flex flex-col gap-2 sm:flex-col sm:space-x-0">
            <Button
              type="button"
              className="w-full"
              disabled={createInviteLinkMutation.isPending}
              onClick={openPatientInviteDialog}
            >
              {createInviteLinkMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              {t.messengerInvitePatient}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={createInviteLinkMutation.isPending}
              onClick={() => createInviteLinkMutation.mutate("homeopath")}
            >
              {t.messengerInviteHomeopath}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={inviteLinkData.open}
        onOpenChange={(open) => {
          setInviteLinkData((prev) => ({ ...prev, open }));
          if (!open) sessionStorage.removeItem(PENDING_PATIENT_INVITE_KEY);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {inviteLinkData.inviteType === "homeopath"
                ? t.inviteLinkForHomeopath
                : t.inviteLinkForPatient}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-md border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground mb-1">Ссылка-приглашение</p>
              <p className="break-all text-sm">{inviteLinkData.inviteUrl}</p>
            </div>
            <p className="text-sm text-muted-foreground">
              {inviteLinkData.inviteType === "patient"
                ? t.inviteLinkNoExpiry
                : t.inviteLinkValid24h}
            </p>
            <DialogFooter className="flex flex-row justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  if (!inviteLinkData.inviteUrl) return;
                  await navigator.clipboard.writeText(inviteLinkData.inviteUrl);
                  toast({ title: "Ссылка скопирована" });
                }}
              >
                <Copy className="h-4 w-4 mr-2" />
                Скопировать
              </Button>
              <Button
                type="button"
                onClick={async () => {
                  if (!inviteLinkData.inviteUrl) return;
                  if (navigator.share) {
                    try {
                      await navigator.share({
                        title: "Приглашение в hovial",
                        text: "Присоединяйтесь по ссылке:",
                        url: inviteLinkData.inviteUrl,
                      });
                    } catch {
                      // ignore user cancel
                    }
                  } else {
                    await navigator.clipboard.writeText(inviteLinkData.inviteUrl);
                    toast({ title: "Ссылка скопирована" });
                  }
                }}
              >
                <Share2 className="h-4 w-4 mr-2" />
                Поделиться
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isAdmin && patientInviteOpen}
        onOpenChange={(open) => {
          if (!open) {
            setPatientInviteOpen(false);
            setPatientInviteName("");
            setPatientGreetingEditorOpen(false);
          }
        }}
      >
        <DialogContent className="max-h-[min(90vh,44rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t.messengerPatientInviteNameTitle}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{t.messengerPatientInviteNameHint}</p>
          <Input
            value={patientInviteName}
            onChange={(e) => setPatientInviteName(e.target.value)}
            placeholder={t.messengerPatientInviteNamePlaceholder}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && patientInviteName.trim() && !createPatientInviteMutation.isPending) {
                e.preventDefault();
                submitPatientInvite();
              }
            }}
          />
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={sendPatientGreeting}
                  onCheckedChange={(checked) => setSendPatientGreeting(checked === true)}
                  data-testid="checkbox-patient-invite-greeting"
                />
                {t.patientInviteGreeting}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-muted-foreground"
                onClick={() => setPatientGreetingEditorOpen((open) => !open)}
                aria-expanded={patientGreetingEditorOpen}
                data-testid="button-preview-patient-invite-greeting"
              >
                <Eye className="mr-1 h-4 w-4" />
                {t.patientInviteGreetingPreview}
              </Button>
            </div>
            {patientGreetingEditorOpen ? (
              <>
                <Textarea
                  value={patientGreeting}
                  onChange={(e) => setPatientGreeting(e.target.value)}
                  rows={8}
                  className="min-h-36 text-sm"
                  data-testid="textarea-patient-invite-greeting"
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={
                      !patientGreeting.trim() ||
                      patientGreeting.trim() === savedPatientGreeting ||
                      savePatientGreetingMutation.isPending
                    }
                    onClick={() => savePatientGreetingMutation.mutate(patientGreeting)}
                    data-testid="button-save-patient-invite-greeting"
                  >
                    {savePatientGreetingMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : null}
                    {t.patientInviteGreetingSave}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="patient-invite-questionnaire">{t.patientInviteQuestionnaire}</Label>
            <Select
              value={patientQuestionnaireId}
              onValueChange={(value) => {
                questionnaireChoiceTouched.current = true;
                setPatientQuestionnaireId(value);
              }}
            >
              <SelectTrigger id="patient-invite-questionnaire" data-testid="select-patient-invite-questionnaire">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t.patientInviteQuestionnaireNone}</SelectItem>
                {(patientQuestionnaireTemplates ?? []).map((tpl) => (
                  <SelectItem key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPatientInviteOpen(false);
                setPatientInviteName("");
                setPatientGreetingEditorOpen(false);
              }}
            >
              {t.cancel}
            </Button>
            <Button
              type="button"
              disabled={
                !patientInviteName.trim() ||
                createPatientInviteMutation.isPending ||
                (sendPatientGreeting && !patientGreeting.trim())
              }
              onClick={submitPatientInvite}
            >
              {createPatientInviteMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                t.messengerInvitePatient
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isAdmin && createConversationType !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCreateConversationType(null);
            setCreateConversationName("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {createConversationType === "group" ? t.createGroup : createConversationType === "channel" ? t.createChannel : ""}
            </DialogTitle>
          </DialogHeader>
          <Input
            value={createConversationName}
            onChange={(e) => setCreateConversationName(e.target.value)}
            placeholder={t.messengerConversationNamePlaceholder}
            autoFocus
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                createConversationName.trim() &&
                createConversationType &&
                !createConversationMutation.isPending
              ) {
                e.preventDefault();
                createConversationMutation.mutate({
                  type: createConversationType,
                  name: createConversationName,
                });
              }
            }}
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCreateConversationType(null);
                setCreateConversationName("");
              }}
            >
              {t.cancel}
            </Button>
            <Button
              type="button"
              disabled={!createConversationName.trim() || createConversationMutation.isPending}
              onClick={() => {
                if (!createConversationType || !createConversationName.trim()) return;
                createConversationMutation.mutate({
                  type: createConversationType,
                  name: createConversationName,
                });
              }}
            >
              {createConversationMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                t.create
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PwaInstallInstructionsSheet
        browser={pwaInstallBrowser}
        onOpenChange={(open) => {
          if (!open) setPwaInstallBrowser(null);
        }}
      />

      <ChannelSubscriptionsDialog
        open={channelSubscriptionsOpen}
        onOpenChange={setChannelSubscriptionsOpen}
        onSelectChannel={(conversationId) => {
          setFolder("channels");
          setLocation(`/messenger/channel/${conversationId}/settings`);
        }}
      />

    </div>
  );
}
