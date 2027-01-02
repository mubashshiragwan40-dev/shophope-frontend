// app/api/whatsapp/webhook/route.ts
import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { handleAutoBotReply, type WaOrderPayload } from "@/lib/wa-bot";

interface WaContact {
  wa_id?: string;
  profile?: {
    name?: string;
  };
}

interface WaMediaObject {
  id?: string;
  caption?: string;
  filename?: string;
  mime_type?: string;
}

interface WaMessage {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  context?: {
    from?: string;
    id?: string;
  };
  text?: { body?: string };
  image?: WaMediaObject;
  document?: WaMediaObject;
  audio?: WaMediaObject;
  video?: WaMediaObject;
  button?: { text?: string; payload?: string };
  interactive?: {
    type?: string;
    button_reply?: { title?: string; id?: string };
    list_reply?: { title?: string; id?: string };
    nfm_reply?: {
      response_json?: string;
      body?: string;
      name?: string;
    };
  };
  order?: {
    catalog_id?: string;
    text?: string;
    product_items?: Array<{
      product_retailer_id?: string;
      quantity?: number | string;
      item_price?: number | string;
      currency?: string;
    }>;
  };
}

interface WaStatus {
  id?: string;
  recipient_id?: string;
  status?: string;
  timestamp?: string;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

interface WaChangeValue {
  messaging_product?: string;
  contacts?: WaContact[];
  messages?: WaMessage[];
  statuses?: WaStatus[];
}

interface WaWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: WaChangeValue;
    }>;
  }>;
}

const ALLOWED_STATUSES = new Set([
  "received",
  "sent",
  "delivered",
  "read",
  "failed",
]);

function normalizePhone(raw: string | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

function toIsoTimestamp(rawSeconds: string | undefined): string {
  if (!rawSeconds) return new Date().toISOString();
  const num = Number(rawSeconds);
  if (!Number.isFinite(num) || num <= 0) return new Date().toISOString();
  return new Date(num * 1000).toISOString();
}

function verifySignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  const appSecret = process.env.META_WA_APP_SECRET?.trim();
  if (!appSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;

  const expectedHex = createHmac("sha256", appSecret)
    .update(rawBody, "utf8")
    .digest("hex");
  const receivedHex = signatureHeader.slice("sha256=".length).trim();

  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const receivedBuf = Buffer.from(receivedHex, "utf8");
  if (expectedBuf.length !== receivedBuf.length) return false;

  return timingSafeEqual(expectedBuf, receivedBuf);
}

async function saveInboundMediaToSupabase(
  mediaId: string,
  fallbackMime: string
): Promise<string | null> {
  const token = process.env.META_WA_ACCESS_TOKEN?.trim();
  const version = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
  if (!token || !mediaId) return null;

  try {
    // 1. Get temporary download URL from Meta
    const metaRes = await fetch(
      `https://graph.facebook.com/${version}/${mediaId}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      }
    );
    if (!metaRes.ok) {
      console.error("[wa-webhook] Media meta lookup failed:", metaRes.status);
      return null;
    }

    const meta = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
    };
    if (!meta.url) return null;

    // 2. Download binary file
    const fileRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!fileRes.ok) {
      console.error("[wa-webhook] Media download failed:", fileRes.status);
      return null;
    }

    const buffer = Buffer.from(await fileRes.arrayBuffer());
    const mime = (meta.mime_type || fallbackMime).split(";")[0].trim();

    let ext = "bin";
    if (mime.includes("video")) ext = "mp4";
    else if (mime.includes("audio")) ext = "ogg";
    else if (mime.includes("png")) ext = "png";
    else if (mime.includes("webp")) ext = "webp";
    else if (mime.includes("jpeg") || mime.includes("jpg")) ext = "jpg";
    else if (mime.includes("pdf")) ext = "pdf";

    const filePath = `inbound/${Date.now()}_${mediaId}.${ext}`;

    // 3. Upload to Supabase public bucket "whatsapp-media"
    const supabase = getSupabaseAdmin();
    const { error } = await supabase.storage
      .from("whatsapp-media")
      .upload(filePath, buffer, {
        contentType: mime,
        upsert: false,
      });

    if (error) {
      console.error("[wa-webhook] Supabase storage upload failed:", error.message);
      return null;
    }

    const { data } = supabase.storage
      .from("whatsapp-media")
      .getPublicUrl(filePath);

    return data.publicUrl || null;
  } catch (err) {
    console.error("[wa-webhook] saveInboundMediaToSupabase error:", err);
    return null;
  }
}

function extractMessageContent(msg: WaMessage): {
  messageType: string;
  body: string;
  orderPayload?: WaOrderPayload;
} {
  const msgType = msg.type || "text";

  if (msgType === "order" && msg.order) {
    const items = Array.isArray(msg.order.product_items)
      ? msg.order.product_items
      : [];
    const summary = items
      .map(
        (it) =>
          `${it.product_retailer_id || "SKU"} x${it.quantity || 1} (${it.item_price ?? "?"} ${it.currency || "KWD"})`
      )
      .join(", ");
    const note = msg.order.text?.trim() ? ` | Note: ${msg.order.text.trim()}` : "";

    return {
      messageType: "order",
      body: `[Catalog Cart Order] ${summary || "Empty cart"}${note}`,
      orderPayload: {
        catalog_id: msg.order.catalog_id,
        text: msg.order.text?.trim(),
        product_items: items.map((it) => ({
          product_retailer_id: String(it.product_retailer_id || "").trim(),
          quantity: Math.max(1, Number(it.quantity || 1)),
          item_price: Number(it.item_price || 0),
          currency: it.currency || "KWD",
        })),
      },
    };
  }

  if (msgType === "text") {
    return {
      messageType: "text",
      body: msg.text?.body?.trim() || "[Empty text message]",
    };
  }
  if (msgType === "image") {
    const caption = msg.image?.caption?.trim();
    return {
      messageType: "image",
      body: caption ? `[Image] ${caption}` : "[Image received]",
    };
  }
  if (msgType === "document") {
    const name = msg.document?.filename?.trim() || "document";
    const caption = msg.document?.caption?.trim();
    return {
      messageType: "document",
      body: caption ? `[Document: ${name}] ${caption}` : `[Document: ${name}]`,
    };
  }
  if (msgType === "audio") {
    return { messageType: "audio", body: "[Voice / Audio message]" };
  }
  if (msgType === "video") {
    const caption = msg.video?.caption?.trim();
    return {
      messageType: "video",
      body: caption ? `[Video] ${caption}` : "[Video received]",
    };
  }
  if (msgType === "button") {
    return {
      messageType: "button",
      body: msg.button?.text?.trim() || "[Button reply]",
    };
  }
  if (msgType === "interactive") {
    if (msg.interactive?.nfm_reply?.response_json) {
      return {
        messageType: "interactive",
        body: `[FLOW_ADDRESS_SUBMIT] ${msg.interactive.nfm_reply.response_json}`,
      };
    }
    const title =
      msg.interactive?.button_reply?.title?.trim() ||
      msg.interactive?.list_reply?.title?.trim();
    return {
      messageType: "interactive",
      body: title ? `[Reply] ${title}` : "[Interactive reply]",
    };
  }

  return { messageType: msgType, body: `[${msgType} message]` };
}

/**
 * GET /api/whatsapp/webhook
 * Meta Cloud API webhook verification challenge.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const verifyToken = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const expectedToken = process.env.META_WA_WEBHOOK_VERIFY_TOKEN?.trim();

  if (
    mode === "subscribe" &&
    expectedToken &&
    verifyToken === expectedToken &&
    challenge
  ) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * POST /api/whatsapp/webhook
 * Receives inbound customer messages and delivery status updates from Meta.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const rawBody = await request.text().catch(() => "");
  const signature = request.headers.get("x-hub-signature-256");

  if (!verifySignature(rawBody, signature)) {
    console.warn("[wa-webhook] Invalid X-Hub-Signature-256");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: WaWebhookPayload | null = null;
  try {
    payload = JSON.parse(rawBody) as WaWebhookPayload;
  } catch {
    return NextResponse.json({ received: true }, { status: 200 });
  }

  if (
    payload?.object !== "whatsapp_business_account" ||
    !Array.isArray(payload.entry)
  ) {
    return NextResponse.json({ received: true }, { status: 200 });
  }

  try {
    const supabase = getSupabaseAdmin();

    for (const entry of payload.entry) {
      if (!Array.isArray(entry.changes)) continue;

      for (const change of entry.changes) {
        const value = change.value;
        if (!value) continue;

        // 1. Inbound customer messages
        if (Array.isArray(value.messages) && value.messages.length > 0) {
          const contactsByWaId = new Map<string, string>();
          if (Array.isArray(value.contacts)) {
            for (const c of value.contacts) {
              const id = normalizePhone(c.wa_id);
              const name = c.profile?.name?.trim();
              if (id && name) contactsByWaId.set(id, name);
            }
          }

          const rows = await Promise.all(
            value.messages.map(async (msg) => {
              const phone = normalizePhone(msg.from);
              if (!phone) return null;

              const { messageType, body } = extractMessageContent(msg);
              const customerName = contactsByWaId.get(phone) ?? null;

              let mediaUrl: string | null = null;
              if (msg.type === "video" && msg.video?.id) {
                mediaUrl = await saveInboundMediaToSupabase(
                  msg.video.id,
                  msg.video.mime_type || "video/mp4"
                );
              } else if (msg.type === "image" && msg.image?.id) {
                mediaUrl = await saveInboundMediaToSupabase(
                  msg.image.id,
                  msg.image.mime_type || "image/jpeg"
                );
              } else if (msg.type === "audio" && msg.audio?.id) {
                mediaUrl = await saveInboundMediaToSupabase(
                  msg.audio.id,
                  msg.audio.mime_type || "audio/ogg"
                );
              } else if (msg.type === "document" && msg.document?.id) {
                mediaUrl = await saveInboundMediaToSupabase(
                  msg.document.id,
                  msg.document.mime_type || "application/pdf"
                );
              }

              return {
                wa_message_id: msg.id?.trim() || null,
                phone_number: phone,
                customer_name: customerName,
                direction: "inbound",
                message_type: messageType,
                body,
                media_url: mediaUrl,
                status: "received",
                created_at: toIsoTimestamp(msg.timestamp),
              };
            })
          );

          const validRows = rows.filter(
            (row): row is NonNullable<typeof row> => row !== null
          );

          if (validRows.length > 0) {
            const withWaId = validRows.filter((r) => Boolean(r.wa_message_id));
            const withoutWaId = validRows.filter((r) => !r.wa_message_id);

            if (withWaId.length > 0) {
              const { error } = await supabase
                .from("whatsapp_messages")
                .upsert(withWaId, {
                  onConflict: "wa_message_id",
                  ignoreDuplicates: true,
                });
              if (error) {
                console.error(
                  "[wa-webhook] Inbound upsert error:",
                  error.message
                );
              }
            }

            if (withoutWaId.length > 0) {
              const { error } = await supabase
                .from("whatsapp_messages")
                .insert(withoutWaId);
              if (error) {
                console.error(
                  "[wa-webhook] Inbound insert error:",
                  error.message
                );
              }
            }
          }

          // Trigger AI auto-reply / Flow / Saved Address checkout
          for (const msg of value.messages) {
            const phone = normalizePhone(msg.from);
            if (!phone) continue;

            const { messageType, body, orderPayload } =
              extractMessageContent(msg);
            const customerName = contactsByWaId.get(phone) ?? null;

            await handleAutoBotReply({
              phone,
              customerName,
              messageType,
              textBody:
                msg.type === "text" ? msg.text?.body?.trim() || "" : body,
              imageId: msg.type === "image" ? msg.image?.id : undefined,
              audioId: msg.type === "audio" ? msg.audio?.id : undefined,
              videoId: msg.type === "video" ? msg.video?.id : undefined,
              orderPayload,
              replyToWaMessageId: msg.context?.id?.trim() || undefined,
            });
          }
        }

        // 2. Delivery status receipts
        if (Array.isArray(value.statuses) && value.statuses.length > 0) {
          for (const st of value.statuses) {
            const waMessageId = st.id?.trim();
            const nextStatus = st.status?.trim().toLowerCase() || "";
            if (!waMessageId || !ALLOWED_STATUSES.has(nextStatus)) continue;

            const { error } = await supabase
              .from("whatsapp_messages")
              .update({ status: nextStatus })
              .eq("wa_message_id", waMessageId);

            if (error) {
              console.error(
                "[wa-webhook] Status update error:",
                error.message
              );
            }
          }
        }
      }
    }
  } catch (err: unknown) {
    console.error("[wa-webhook] Processing error:", err);
  }

  return NextResponse.json({ received: true }, { status: 200 });
}