// app/api/whatsapp/send/route.ts
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const DEFAULT_GRAPH_VERSION =
  process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";

type MessageKind = "text" | "template" | "image" | "document" | "location";

interface SendRequestBody {
  to?: unknown;
  type?: unknown;
  body?: unknown;
  customerName?: unknown;
  templateName?: unknown;
  languageCode?: unknown;
  bodyParams?: unknown;
  mediaUrl?: unknown;
  fileName?: unknown;
  caption?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  locationName?: unknown;
  locationAddress?: unknown;
}

interface MetaSendResponse {
  messages?: Array<{ id?: string }>;
  error?: { message?: string; code?: number };
}

function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isAdminAuthorized(request: Request): boolean {
  const expected = process.env.ADMIN_IMPORT_TOKEN?.trim();
  if (!expected) return false;

  const authHeader = (request.headers.get("authorization") ?? "").trim();
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const headerToken = (request.headers.get("x-admin-token") ?? "").trim();
  const candidate = bearer || headerToken;

  if (!candidate) return false;
  return safeEqual(candidate, expected);
}

function parseTemplateParams(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function normalizeMessageType(raw: unknown): MessageKind {
  if (
    raw === "template" ||
    raw === "image" ||
    raw === "document" ||
    raw === "location"
  ) {
    return raw;
  }
  return "text";
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const phoneNumberId = process.env.META_WA_PHONE_NUMBER_ID?.trim();
  const accessToken = process.env.META_WA_ACCESS_TOKEN?.trim();

  if (!phoneNumberId || !accessToken) {
    return NextResponse.json(
      { error: "Missing META_WA_PHONE_NUMBER_ID or META_WA_ACCESS_TOKEN." },
      { status: 500 }
    );
  }

  let payload: SendRequestBody;
  try {
    payload = (await request.json()) as SendRequestBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const to = normalizePhone(typeof payload.to === "string" ? payload.to : "");
  if (to.length < 7 || to.length > 15) {
    return NextResponse.json(
      { error: "Invalid recipient phone number." },
      { status: 400 }
    );
  }

  const messageType = normalizeMessageType(payload.type);
  const customerName =
    typeof payload.customerName === "string" && payload.customerName.trim()
      ? payload.customerName.trim()
      : null;

  const supabase = getSupabaseAdmin();

  // Check last inbound customer message for the 24-hour service window.
  const { data: lastInbound, error: inboundErr } = await supabase
    .from("whatsapp_messages")
    .select("created_at, customer_name")
    .eq("phone_number", to)
    .eq("direction", "inbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (inboundErr) {
    console.error("[wa-send] Window lookup failed:", inboundErr.message);
    return NextResponse.json(
      { error: "Could not verify 24-hour session window." },
      { status: 500 }
    );
  }

  const lastInboundMs = lastInbound?.created_at
    ? new Date(lastInbound.created_at).getTime()
    : 0;
  const within24h =
    lastInboundMs > 0 && Date.now() - lastInboundMs <= WINDOW_24H_MS;

  const resolvedName =
    customerName ||
    (typeof lastInbound?.customer_name === "string" &&
    lastInbound.customer_name.trim()
      ? lastInbound.customer_name.trim()
      : null);

  let metaBody: Record<string, unknown>;
  let storedBody = "";

  if (messageType === "text") {
    const textBody = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!textBody) {
      return NextResponse.json(
        { error: "Message body is required for text messages." },
        { status: 400 }
      );
    }
    if (textBody.length > 4096) {
      return NextResponse.json(
        { error: "Message body exceeds 4096 characters." },
        { status: 400 }
      );
    }
    if (!within24h) {
      return NextResponse.json(
        {
          error:
            "24-hour customer service window has expired. Send an approved template instead.",
          code: "WINDOW_EXPIRED",
        },
        { status: 409 }
      );
    }

    storedBody = textBody;
    metaBody = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: {
        preview_url: false,
        body: textBody,
      },
    };
  } else if (messageType === "image") {
    const mediaUrl =
      typeof payload.mediaUrl === "string" ? payload.mediaUrl.trim() : "";
    const caption =
      typeof payload.caption === "string" ? payload.caption.trim() : "";

    if (!mediaUrl || !isValidHttpUrl(mediaUrl)) {
      return NextResponse.json(
        { error: "Valid HTTPS mediaUrl is required for image messages." },
        { status: 400 }
      );
    }
    if (!within24h) {
      return NextResponse.json(
        {
          error:
            "24-hour customer service window has expired. Send an approved template instead.",
          code: "WINDOW_EXPIRED",
        },
        { status: 409 }
      );
    }

    storedBody = caption ? `${caption}\n${mediaUrl}` : mediaUrl;
    metaBody = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "image",
      image: {
        link: mediaUrl,
        ...(caption ? { caption: caption.slice(0, 1024) } : {}),
      },
    };
  } else if (messageType === "document") {
    const mediaUrl =
      typeof payload.mediaUrl === "string" ? payload.mediaUrl.trim() : "";
    const caption =
      typeof payload.caption === "string" ? payload.caption.trim() : "";
    const fileName =
      typeof payload.fileName === "string" && payload.fileName.trim()
        ? payload.fileName.trim().slice(0, 240)
        : "document.pdf";

    if (!mediaUrl || !isValidHttpUrl(mediaUrl)) {
      return NextResponse.json(
        { error: "Valid HTTPS mediaUrl is required for document messages." },
        { status: 400 }
      );
    }
    if (!within24h) {
      return NextResponse.json(
        {
          error:
            "24-hour customer service window has expired. Send an approved template instead.",
          code: "WINDOW_EXPIRED",
        },
        { status: 409 }
      );
    }

    storedBody = caption
      ? `[Document: ${fileName}] ${caption}\n${mediaUrl}`
      : `[Document: ${fileName}] ${mediaUrl}`;
    metaBody = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "document",
      document: {
        link: mediaUrl,
        filename: fileName,
        ...(caption ? { caption: caption.slice(0, 1024) } : {}),
      },
    };
  } else if (messageType === "location") {
    const lat = Number(payload.latitude);
    const lng = Number(payload.longitude);
    const locName =
      typeof payload.locationName === "string" && payload.locationName.trim()
        ? payload.locationName.trim().slice(0, 200)
        : "Shop & Hope Kuwait";
    const locAddress =
      typeof payload.locationAddress === "string" &&
      payload.locationAddress.trim()
        ? payload.locationAddress.trim().slice(0, 300)
        : undefined;

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return NextResponse.json(
        { error: "Valid latitude and longitude are required." },
        { status: 400 }
      );
    }
    if (!within24h) {
      return NextResponse.json(
        {
          error:
            "24-hour customer service window has expired. Send an approved template instead.",
          code: "WINDOW_EXPIRED",
        },
        { status: 409 }
      );
    }

    const mapUrl = `https://maps.google.com/?q=${lat},${lng}`;
    storedBody = `[Location: ${locName}]${locAddress ? ` ${locAddress} —` : ""} ${mapUrl}`;
    metaBody = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "location",
      location: {
        latitude: lat,
        longitude: lng,
        name: locName,
        ...(locAddress ? { address: locAddress } : {}),
      },
    };
  } else {
    const templateName =
      typeof payload.templateName === "string" && payload.templateName.trim()
        ? payload.templateName.trim()
        : process.env.META_WA_TEMPLATE_ORDER_CONFIRMED?.trim() ||
          "order_confirmation_kw";

    const languageCode =
      typeof payload.languageCode === "string" && payload.languageCode.trim()
        ? payload.languageCode.trim()
        : process.env.META_WA_TEMPLATE_LANG?.trim() || "en";

    const bodyParams = parseTemplateParams(payload.bodyParams);

    const templateObj: Record<string, unknown> = {
      name: templateName,
      language: { code: languageCode },
    };

    if (bodyParams.length > 0) {
      templateObj.components = [
        {
          type: "body",
          parameters: bodyParams.map((text) => ({ type: "text", text })),
        },
      ];
    }

    storedBody = bodyParams.length
      ? `[Template: ${templateName}] ${bodyParams.join(" | ")}`
      : `[Template: ${templateName}]`;

    metaBody = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "template",
      template: templateObj,
    };
  }

  let metaJson: MetaSendResponse = {};
  let metaOk = false;

  try {
    const res = await fetch(
      `https://graph.facebook.com/${DEFAULT_GRAPH_VERSION}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(metaBody),
        cache: "no-store",
      }
    );

    metaJson = (await res.json().catch(() => ({}))) as MetaSendResponse;
    metaOk = res.ok;
  } catch (err: unknown) {
    console.error("[wa-send] Network error:", err);
  }

  const waMessageId = metaJson.messages?.[0]?.id?.trim() || null;
  const status = metaOk ? "sent" : "failed";

  const { data: savedRow, error: insertErr } = await supabase
    .from("whatsapp_messages")
    .insert({
      wa_message_id: waMessageId,
      phone_number: to,
      customer_name: resolvedName,
      direction: "outbound",
      message_type: messageType,
      body: storedBody,
      status,
    })
    .select("*")
    .single();

  if (insertErr) {
    console.error("[wa-send] DB insert failed:", insertErr.message);
  }

  if (!metaOk) {
    return NextResponse.json(
      {
        error:
          metaJson.error?.message || "Failed to send WhatsApp message via Meta.",
        message: savedRow ?? null,
      },
      { status: 502 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      waMessageId,
      within24h,
      message: savedRow ?? null,
    },
    { status: 200 }
  );
}