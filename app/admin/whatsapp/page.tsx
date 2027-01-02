// app/admin/whatsapp/page.tsx
"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { createClient } from "@supabase/supabase-js";

interface WhatsAppMessage {
  id: string;
  wa_message_id: string | null;
  phone_number: string;
  customer_name: string | null;
  direction: "inbound" | "outbound";
  message_type: string;
  body: string;
  media_url?: string | null;
  status: "received" | "sent" | "delivered" | "read" | "failed" | string;
  created_at: string;
}

interface ConversationSummary {
  phone_number: string;
  customer_name: string | null;
  last_body: string;
  last_at: string;
  last_direction: "inbound" | "outbound";
  last_inbound_at: string | null;
  unread_count: number;
}

interface PendingAttachment {
  kind: "image" | "document";
  fileName: string;
  url: string;
}

const TOKEN_STORAGE_KEY = "shophope_admin_import_token";
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusBadge(status: string): string {
  if (status === "read") return "✓✓ Read";
  if (status === "delivered") return "✓✓ Delivered";
  if (status === "sent") return "✓ Sent";
  if (status === "failed") return "! Failed";
  return "";
}

function isWithin24h(lastInboundIso: string | null, nowMs: number): boolean {
  if (!lastInboundIso || nowMs <= 0) return false;
  const t = new Date(lastInboundIso).getTime();
  if (!Number.isFinite(t) || t <= 0) return false;
  return nowMs - t <= WINDOW_24H_MS;
}

function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s)]+/i);
  return match ? match[0] : null;
}

export default function AdminWhatsAppInboxPage(): ReactNode {
  const [tokenInput, setTokenInput] = useState<string>("");
  const [adminToken, setAdminToken] = useState<string>("");
  const [authError, setAuthError] = useState<string>("");

  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [selectedPhone, setSelectedPhone] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [seenInboundByPhone, setSeenInboundByPhone] = useState<
    Record<string, string>
  >({});

  const [replyText, setReplyText] = useState<string>("");
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [sendError, setSendError] = useState<string>("");

  // Location modal state
  const [locationModalOpen, setLocationModalOpen] = useState<boolean>(false);
  const [locLat, setLocLat] = useState<string>("29.3375");
  const [locLng, setLocLng] = useState<string>("48.0247");
  const [locName, setLocName] = useState<string>("Shop & Hope Kuwait");
  const [locAddress, setLocAddress] = useState<string>(
    "Floor S1, Shop 1, Abdulla Al-Salem St, Al-Qibla, Kuwait City"
  );
  const [sendingLocation, setSendingLocation] = useState<boolean>(false);
  const [locationError, setLocationError] = useState<string>("");

  // New outbound template modal state
  const [newChatOpen, setNewChatOpen] = useState<boolean>(false);
  const [newPhone, setNewPhone] = useState<string>("965");
  const [newCustomerName, setNewCustomerName] = useState<string>("");
  const [templateName, setTemplateName] = useState<string>(
    "order_confirmation_kw"
  );
  const [templateLang, setTemplateLang] = useState<string>("en");
  const [templateParamsRaw, setTemplateParamsRaw] = useState<string>("");
  const [sendingTemplate, setSendingTemplate] = useState<boolean>(false);
  const [templateError, setTemplateError] = useState<string>("");

  const [nowMs, setNowMs] = useState<number>(0);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const prevThreadLenRef = useRef<number>(0);
  const prevPhoneRef = useRef<string>("");
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const saved =
      typeof window !== "undefined"
        ? window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || ""
        : "";
    if (saved) {
      setAdminToken(saved);
      setTokenInput(saved);
    }
  }, []);

  useEffect(() => {
    const syncClock = (): void => setNowMs(Date.now());
    const initTimer = window.setTimeout(syncClock, 0);
    const intervalTimer = window.setInterval(syncClock, 60_000);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(intervalTimer);
    };
  }, []);

  const loadMessages = useCallback(
    async (tokenToUse: string, silent = false) => {
      if (!tokenToUse) return;
      if (!silent) setLoading(true);
      setAuthError("");

      try {
        const res = await fetch("/api/whatsapp/messages", {
          headers: { Authorization: `Bearer ${tokenToUse}` },
          cache: "no-store",
        });

        if (res.status === 401) {
          setAuthError("Invalid ADMIN_IMPORT_TOKEN.");
          setAdminToken("");
          window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
          return;
        }

        const data = (await res.json()) as {
          messages?: WhatsAppMessage[];
          error?: string;
        };
        if (!res.ok) {
          setAuthError(data.error || "Could not load messages.");
          return;
        }

        const rows = data.messages ?? [];
        setMessages(rows);
        setSelectedPhone((prev) => {
          if (prev) return prev;
          const first = rows[0]?.phone_number;
          return first || "";
        });
      } catch {
        setAuthError("Network error while loading messages.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!adminToken) return;
    const initialLoad = window.setTimeout(() => {
      void loadMessages(adminToken, false);
    }, 0);

    const poll = window.setInterval(() => {
      void loadMessages(adminToken, true);
    }, 10_000);

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    let unsubscribe: (() => void) | undefined;

    if (supabaseUrl && supabaseAnon) {
      const client = createClient(supabaseUrl, supabaseAnon);
      const channel = client
        .channel("wa-inbox-realtime")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "whatsapp_messages" },
          () => {
            void loadMessages(adminToken, true);
          }
        )
        .subscribe();

      unsubscribe = () => {
        void client.removeChannel(channel);
      };
    }

    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(poll);
      unsubscribe?.();
    };
  }, [adminToken, loadMessages]);

  const conversations = useMemo<ConversationSummary[]>(() => {
    const map = new Map<string, ConversationSummary>();

    for (const m of messages) {
      const phone = m.phone_number;
      let existing = map.get(phone);
      if (!existing) {
        existing = {
          phone_number: phone,
          customer_name: m.customer_name,
          last_body: m.body,
          last_at: m.created_at,
          last_direction: m.direction,
          last_inbound_at: m.direction === "inbound" ? m.created_at : null,
          unread_count: 0,
        };
        map.set(phone, existing);
      } else {
        if (!existing.customer_name && m.customer_name) {
          existing.customer_name = m.customer_name;
        }
        if (
          m.direction === "inbound" &&
          (!existing.last_inbound_at ||
            new Date(m.created_at).getTime() >
              new Date(existing.last_inbound_at).getTime())
        ) {
          existing.last_inbound_at = m.created_at;
        }
      }

      const seenAt = seenInboundByPhone[phone];
      const isUnreadInbound =
        m.direction === "inbound" &&
        phone !== selectedPhone &&
        (!seenAt ||
          new Date(m.created_at).getTime() > new Date(seenAt).getTime());
      if (isUnreadInbound) {
        existing.unread_count += 1;
      }
    }

    const q = searchQuery.trim().toLowerCase();
    return Array.from(map.values())
      .filter((c) => {
        if (!q) return true;
        return (
          c.phone_number.toLowerCase().includes(q) ||
          (c.customer_name ?? "").toLowerCase().includes(q) ||
          c.last_body.toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) => new Date(b.last_at).getTime() - new Date(a.last_at).getTime()
      );
  }, [messages, searchQuery, seenInboundByPhone, selectedPhone]);

  const activeThread = useMemo<WhatsAppMessage[]>(() => {
    if (!selectedPhone) return [];
    return messages
      .filter((m) => m.phone_number === selectedPhone)
      .sort(
        (a, b) =>
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
  }, [messages, selectedPhone]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.phone_number === selectedPhone) ?? null,
    [conversations, selectedPhone]
  );

  const windowActive = useMemo(
    () => isWithin24h(activeConversation?.last_inbound_at ?? null, nowMs),
    [activeConversation?.last_inbound_at, nowMs]
  );

  useEffect(() => {
    if (!selectedPhone) return;
    const latestInbound = messages.find(
      (m) => m.phone_number === selectedPhone && m.direction === "inbound"
    );
    if (!latestInbound) return;

    const timer = window.setTimeout(() => {
      setSeenInboundByPhone((prev) =>
        prev[selectedPhone] === latestInbound.created_at
          ? prev
          : { ...prev, [selectedPhone]: latestInbound.created_at }
      );
    }, 0);

    return () => window.clearTimeout(timer);
  }, [selectedPhone, messages]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;

    const phoneChanged = prevPhoneRef.current !== selectedPhone;
    const countIncreased = activeThread.length > prevThreadLenRef.current;

    prevPhoneRef.current = selectedPhone;
    prevThreadLenRef.current = activeThread.length;

    if (phoneChanged || countIncreased) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeThread.length, selectedPhone]);

  function handleUnlock(e: FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) {
      setAuthError("Admin token is required.");
      return;
    }
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, cleaned);
    setAdminToken(cleaned);
  }

  async function handleAttachmentSelect(
    e: ChangeEvent<HTMLInputElement>,
    kind: "image" | "document"
  ): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !windowActive) return;

    setUploadingAttachment(true);
    setSendError("");

    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", kind === "image" ? "whatsapp-images" : "whatsapp-docs");

      const res = await fetch("/api/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: fd,
      });

      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setSendError(data.error || "Attachment upload failed.");
        return;
      }

      setAttachment({
        kind,
        fileName: file.name,
        url: data.url,
      });
    } catch {
      setSendError("Network error while uploading attachment.");
    } finally {
      setUploadingAttachment(false);
    }
  }

  async function handleSendComposer(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!selectedPhone || sending || !windowActive) return;
    if (!replyText.trim() && !attachment) return;

    setSending(true);
    setSendError("");

    try {
      const payload = attachment
        ? {
            to: selectedPhone,
            type: attachment.kind,
            mediaUrl: attachment.url,
            fileName: attachment.fileName,
            caption: replyText.trim() || undefined,
            customerName: activeConversation?.customer_name ?? undefined,
          }
        : {
            to: selectedPhone,
            type: "text",
            body: replyText.trim(),
            customerName: activeConversation?.customer_name ?? undefined,
          };

      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        error?: string;
        message?: WhatsAppMessage;
      };

      if (!res.ok) {
        setSendError(data.error || "Failed to send message.");
      } else {
        setReplyText("");
        setAttachment(null);
        if (data.message) {
          setMessages((prev) => [data.message!, ...prev]);
        } else {
          await loadMessages(adminToken, true);
        }
      }
    } catch {
      setSendError("Network error while sending message.");
    } finally {
      setSending(false);
    }
  }

  async function handleSendLocation(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!selectedPhone || sendingLocation || !windowActive) return;

    const lat = Number(locLat);
    const lng = Number(locLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      setLocationError("Enter valid latitude and longitude.");
      return;
    }

    setSendingLocation(true);
    setLocationError("");

    try {
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          to: selectedPhone,
          type: "location",
          latitude: lat,
          longitude: lng,
          locationName: locName.trim() || "Shop & Hope Kuwait",
          locationAddress: locAddress.trim() || undefined,
          customerName: activeConversation?.customer_name ?? undefined,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        message?: WhatsAppMessage;
      };

      if (!res.ok) {
        setLocationError(data.error || "Failed to send location.");
      } else {
        setLocationModalOpen(false);
        if (data.message) {
          setMessages((prev) => [data.message!, ...prev]);
        } else {
          await loadMessages(adminToken, true);
        }
      }
    } catch {
      setLocationError("Network error while sending location.");
    } finally {
      setSendingLocation(false);
    }
  }

  function handleUseCurrentGps(): void {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationError("Geolocation is not supported in this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocLat(pos.coords.latitude.toFixed(6));
        setLocLng(pos.coords.longitude.toFixed(6));
        setLocationError("");
      },
      () => {
        setLocationError("Could not read GPS location. Enter coordinates manually.");
      }
    );
  }

  async function handleSendTemplate(
    e: FormEvent<HTMLFormElement>
  ): Promise<void> {
    e.preventDefault();
    const cleanPhone = newPhone.replace(/\D/g, "");
    if (cleanPhone.length < 7 || sendingTemplate) {
      setTemplateError("Enter a valid phone number (e.g. 965XXXXXXXX).");
      return;
    }

    setSendingTemplate(true);
    setTemplateError("");

    const bodyParams = templateParamsRaw
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          to: cleanPhone,
          type: "template",
          customerName: newCustomerName.trim() || undefined,
          templateName: templateName.trim() || "order_confirmation_kw",
          languageCode: templateLang.trim() || "en",
          bodyParams,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        message?: WhatsAppMessage;
      };

      if (!res.ok) {
        setTemplateError(data.error || "Failed to send template.");
      } else {
        setSelectedPhone(cleanPhone);
        setNewChatOpen(false);
        setTemplateParamsRaw("");
        if (data.message) {
          setMessages((prev) => [data.message!, ...prev]);
        } else {
          await loadMessages(adminToken, true);
        }
      }
    } catch {
      setTemplateError("Network error while sending template.");
    } finally {
      setSendingTemplate(false);
    }
  }

  if (!adminToken) {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <div className="rounded-xl border border-[#dee2e6] bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-[#212529]">
            WhatsApp Inbox Admin
          </h1>
          <p className="mt-1 text-sm text-[#6c757d]">
            Enter your <code className="text-[#212529]">ADMIN_IMPORT_TOKEN</code>{" "}
            to open the Shop &amp; Hope inbox.
          </p>

          {authError && (
            <div
              role="alert"
              className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {authError}
            </div>
          )}

          <form onSubmit={handleUnlock} className="mt-4 space-y-4">
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Admin token"
              className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm focus:border-[#e91e63] focus:outline-none"
            />
            <button
              type="submit"
              className="w-full rounded-md bg-[#e91e63] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#c2185b]"
            >
              Unlock Inbox
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-[calc(100dvh-96px)] min-h-[560px] max-w-[1380px] flex-col overflow-hidden px-4 py-4">
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#212529]">
            WhatsApp Live Inbox
          </h1>
          <p className="text-sm text-[#6c757d]">
            Shop &amp; Hope internal inbox (Meta Cloud API + Supabase)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setNewPhone(selectedPhone || "965");
              setNewCustomerName(activeConversation?.customer_name || "");
              setTemplateError("");
              setNewChatOpen(true);
            }}
            className="rounded-md bg-[#e91e63] px-4 py-2 text-sm font-semibold text-white hover:bg-[#c2185b]"
          >
            + New Template Chat
          </button>
          <button
            type="button"
            onClick={() => void loadMessages(adminToken, false)}
            className="rounded-md border border-[#dee2e6] bg-white px-3 py-2 text-sm font-medium text-[#212529] hover:bg-gray-50"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
              setAdminToken("");
            }}
            className="rounded-md border border-[#dee2e6] bg-white px-3 py-2 text-sm font-medium text-[#6c757d] hover:text-[#212529]"
          >
            Lock
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 overflow-hidden rounded-xl border border-[#dee2e6] bg-white md:grid-cols-[340px_1fr]">
        {/* Left Sidebar */}
        <aside className="flex min-h-0 flex-col border-r border-[#dee2e6] bg-[#f8f9fa]">
          <div className="shrink-0 border-b border-[#dee2e6] p-3">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search phone, name, message..."
              className="w-full rounded-md border border-[#dee2e6] bg-white px-3 py-2 text-sm focus:border-[#e91e63] focus:outline-none"
            />
          </div>

          <div className="min-h-0 flex-1 divide-y divide-[#e9ecef] overflow-y-auto overscroll-contain">
            {loading && conversations.length === 0 ? (
              <p className="p-4 text-sm text-[#6c757d]">Loading chats...</p>
            ) : conversations.length === 0 ? (
              <p className="p-4 text-sm text-[#6c757d]">
                No conversations yet.
              </p>
            ) : (
              conversations.map((c) => {
                const active = c.phone_number === selectedPhone;
                const liveWindow = isWithin24h(c.last_inbound_at, nowMs);
                return (
                  <button
                    key={c.phone_number}
                    type="button"
                    onClick={() => setSelectedPhone(c.phone_number)}
                    className={`flex w-full items-start justify-between gap-2 px-4 py-3 text-left transition-colors ${
                      active ? "bg-[#fff0f5]" : "hover:bg-white"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-[#212529]">
                          {c.customer_name || `+${c.phone_number}`}
                        </span>
                        <span
                          className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                            liveWindow ? "bg-emerald-500" : "bg-gray-300"
                          }`}
                          title={
                            liveWindow
                              ? "24h reply window open"
                              : "24h window closed"
                          }
                        />
                      </div>
                      {c.customer_name && (
                        <p className="text-xs text-[#6c757d]">
                          +{c.phone_number}
                        </p>
                      )}
                      <p className="mt-1 truncate text-xs text-[#495057]">
                        {c.last_direction === "outbound" ? "You: " : ""}
                        {c.last_body}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-[11px] text-[#6c757d]">
                        {formatTime(c.last_at)}
                      </span>
                      {c.unread_count > 0 && (
                        <span className="rounded-full bg-[#e91e63] px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {c.unread_count}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Thread Pane */}
        <section className="flex min-h-0 flex-col bg-[#efeae2]/40">
          {!selectedPhone ? (
            <div className="flex flex-1 items-center justify-center text-sm text-[#6c757d]">
              Select a conversation on the left or start a new template chat.
            </div>
          ) : (
            <>
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#dee2e6] bg-white px-5 py-3">
                <div>
                  <h2 className="text-base font-bold text-[#212529]">
                    {activeConversation?.customer_name || `+${selectedPhone}`}
                  </h2>
                  <p className="text-xs text-[#6c757d]">+{selectedPhone}</p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    windowActive
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {windowActive
                    ? "24h Window Open (Free text & media allowed)"
                    : "24h Window Closed (Template required)"}
                </span>
              </header>

              <div
                ref={messagesContainerRef}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4"
              >
                {activeThread.map((msg) => {
                  const outbound = msg.direction === "outbound";
                  const mediaUrl =
                    msg.media_url?.trim() || extractFirstUrl(msg.body);
                  const isImageMsg =
                    msg.message_type === "image" && Boolean(mediaUrl);
                  const isVideoMsg =
                    msg.message_type === "video" && Boolean(mediaUrl);
                  const isAudioMsg =
                    msg.message_type === "audio" && Boolean(mediaUrl);

                  return (
                    <div
                      key={msg.id}
                      className={`flex ${
                        outbound ? "justify-end" : "justify-start"
                      }`}
                    >
                      <div
                        className={`max-w-[75%] rounded-lg px-3.5 py-2 text-sm shadow-xs ${
                          outbound
                            ? "bg-[#dcf8c6] text-[#212529]"
                            : "border border-[#e9ecef] bg-white text-[#212529]"
                        }`}
                      >
                        {msg.message_type !== "text" && (
                          <span className="mb-1 inline-block rounded bg-black/5 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#495057]">
                            {msg.message_type}
                          </span>
                        )}

                        {isVideoMsg && mediaUrl && (
                          <video
                            src={mediaUrl}
                            controls
                            playsInline
                            className="mb-2 max-h-72 w-full max-w-[300px] rounded-md border border-black/10 bg-black"
                          />
                        )}

                        {isImageMsg && mediaUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={mediaUrl}
                            alt="WhatsApp attachment"
                            className="mb-2 max-h-60 rounded-md border border-black/10 object-cover"
                          />
                        )}

                        {isAudioMsg && mediaUrl && (
                          <audio
                            src={mediaUrl}
                            controls
                            className="mb-2 w-full min-w-[220px]"
                          />
                        )}

                        <p className="whitespace-pre-wrap break-words">
                          {msg.body}
                        </p>

                        {!isImageMsg && !isVideoMsg && !isAudioMsg && mediaUrl && (
                          <a
                            href={mediaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1.5 inline-block text-xs font-semibold text-[#c2185b] underline"
                          >
                            Open Attachment / Map
                          </a>
                        )}

                        {(isVideoMsg || isImageMsg) && mediaUrl && (
                          <a
                            href={mediaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1 inline-block text-[11px] font-medium text-[#c2185b] underline"
                          >
                            Open in new tab
                          </a>
                        )}

                        <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-[#6c757d]">
                          <span>{formatDateTime(msg.created_at)}</span>
                          {outbound && statusBadge(msg.status) && (
                            <span
                              className={
                                msg.status === "failed"
                                  ? "font-semibold text-red-600"
                                  : ""
                              }
                            >
                              {statusBadge(msg.status)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="shrink-0 border-t border-[#dee2e6] bg-white p-3">
                {sendError && (
                  <p className="mb-2 text-xs font-medium text-red-600">
                    {sendError}
                  </p>
                )}

                {windowActive ? (
                  <div className="space-y-2">
                    {attachment && (
                      <div className="flex items-center justify-between rounded-md border border-[#dee2e6] bg-[#f8f9fa] px-3 py-1.5 text-xs">
                        <span className="truncate font-semibold text-[#212529]">
                          {attachment.kind === "image" ? "Image" : "PDF/Doc"}:{" "}
                          {attachment.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() => setAttachment(null)}
                          className="ml-3 font-bold text-red-600 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    )}

                    <form onSubmit={handleSendComposer} className="flex items-center gap-2">
                      <input
                        ref={imageInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => void handleAttachmentSelect(e, "image")}
                      />
                      <input
                        ref={docInputRef}
                        type="file"
                        accept="application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv"
                        className="hidden"
                        onChange={(e) => void handleAttachmentSelect(e, "document")}
                      />

                      <button
                        type="button"
                        disabled={uploadingAttachment || sending}
                        onClick={() => imageInputRef.current?.click()}
                        className="rounded-md border border-[#dee2e6] bg-[#f8f9fa] px-2.5 py-2 text-xs font-semibold text-[#212529] hover:bg-gray-100 disabled:opacity-50"
                        title="Attach Image"
                      >
                        Image
                      </button>
                      <button
                        type="button"
                        disabled={uploadingAttachment || sending}
                        onClick={() => docInputRef.current?.click()}
                        className="rounded-md border border-[#dee2e6] bg-[#f8f9fa] px-2.5 py-2 text-xs font-semibold text-[#212529] hover:bg-gray-100 disabled:opacity-50"
                        title="Attach PDF / Document"
                      >
                        PDF
                      </button>
                      <button
                        type="button"
                        disabled={uploadingAttachment || sending}
                        onClick={() => {
                          setLocationError("");
                          setLocationModalOpen(true);
                        }}
                        className="rounded-md border border-[#dee2e6] bg-[#f8f9fa] px-2.5 py-2 text-xs font-semibold text-[#212529] hover:bg-gray-100 disabled:opacity-50"
                        title="Send Location Pin"
                      >
                        Location
                      </button>

                      <input
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder={
                          attachment
                            ? "Add optional caption..."
                            : "Type a reply within 24h window..."
                        }
                        className="flex-1 rounded-md border border-[#dee2e6] px-3 py-2 text-sm focus:border-[#e91e63] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={
                          sending ||
                          uploadingAttachment ||
                          (!replyText.trim() && !attachment)
                        }
                        className="rounded-md bg-[#e91e63] px-5 py-2 text-sm font-semibold text-white hover:bg-[#c2185b] disabled:opacity-50"
                      >
                        {uploadingAttachment
                          ? "Uploading..."
                          : sending
                            ? "Sending..."
                            : "Send"}
                      </button>
                    </form>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <span>
                      Last customer reply is older than 24 hours. Use an
                      approved WhatsApp template to message this customer.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setNewPhone(selectedPhone);
                        setNewCustomerName(
                          activeConversation?.customer_name || ""
                        );
                        setTemplateError("");
                        setNewChatOpen(true);
                      }}
                      className="rounded bg-[#212529] px-3 py-1.5 font-semibold text-white hover:bg-[#e91e63]"
                    >
                      Send Template
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Location Pin Modal */}
      {locationModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#212529]">
                Send WhatsApp Location
              </h2>
              <button
                type="button"
                onClick={() => handleUseCurrentGps()}
                className="rounded border border-[#dee2e6] px-2.5 py-1 text-xs font-semibold text-[#c2185b] hover:bg-[#fff0f5]"
              >
                Use GPS
              </button>
            </div>

            {locationError && (
              <p className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-700">
                {locationError}
              </p>
            )}

            <form onSubmit={handleSendLocation} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#212529]">
                    Latitude
                  </label>
                  <input
                    type="text"
                    value={locLat}
                    onChange={(e) => setLocLat(e.target.value)}
                    className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#212529]">
                    Longitude
                  </label>
                  <input
                    type="text"
                    value={locLng}
                    onChange={(e) => setLocLng(e.target.value)}
                    className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#212529]">
                  Location Name
                </label>
                <input
                  type="text"
                  value={locName}
                  onChange={(e) => setLocName(e.target.value)}
                  className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#212529]">
                  Address
                </label>
                <input
                  type="text"
                  value={locAddress}
                  onChange={(e) => setLocAddress(e.target.value)}
                  className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                />
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setLocationModalOpen(false)}
                  className="rounded-md border border-[#dee2e6] px-4 py-2 text-sm text-[#6c757d]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingLocation}
                  className="rounded-md bg-[#e91e63] px-4 py-2 text-sm font-semibold text-white hover:bg-[#c2185b] disabled:opacity-50"
                >
                  {sendingLocation ? "Sending..." : "Send Location"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Template Modal */}
      {newChatOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-bold text-[#212529]">
              Send Approved Template
            </h2>
            <p className="mt-1 text-xs text-[#6c757d]">
              Use digits with country code, e.g. 965XXXXXXXX.
            </p>

            {templateError && (
              <p className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-700">
                {templateError}
              </p>
            )}

            <form onSubmit={handleSendTemplate} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#212529]">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#212529]">
                  Customer Name (optional)
                </label>
                <input
                  type="text"
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#212529]">
                    Template Name
                  </label>
                  <input
                    type="text"
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#212529]">
                    Language Code
                  </label>
                  <input
                    type="text"
                    value={templateLang}
                    onChange={(e) => setTemplateLang(e.target.value)}
                    className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#212529]">
                  Body Params (4 values separated by | for order_confirmation_kw)
                </label>
                <input
                  type="text"
                  value={templateParamsRaw}
                  onChange={(e) => setTemplateParamsRaw(e.target.value)}
                  placeholder="Sara | #1042 | KD 12.500 | Salmiya"
                  className="w-full rounded-md border border-[#dee2e6] px-3 py-2 text-sm"
                />
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewChatOpen(false)}
                  className="rounded-md border border-[#dee2e6] px-4 py-2 text-sm text-[#6c757d]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingTemplate}
                  className="rounded-md bg-[#e91e63] px-4 py-2 text-sm font-semibold text-white hover:bg-[#c2185b] disabled:opacity-50"
                >
                  {sendingTemplate ? "Sending..." : "Send Template"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}