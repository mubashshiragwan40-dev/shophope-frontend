// lib/meta-capi.ts
import { createHash } from "crypto";

const PIXEL_ID: string =
  process.env.NEXT_PUBLIC_META_PIXEL_ID || "1697119197563195";
const ACCESS_TOKEN: string = process.env.META_CAPI_ACCESS_TOKEN || "";
const GRAPH_API_VERSION: string = "v21.0";

export interface SendPurchaseCapiParams {
  eventId: string;
  eventSourceUrl: string;
  valueUsd: number;
  numItems: number;
  contentIds: string[];
  email?: string;
  phone?: string;
  fbp?: string;
  fbc?: string;
  clientIpAddress?: string;
  clientUserAgent?: string;
  testEventCode?: string;
}

function sha256Lower(input: string): string {
  return createHash("sha256")
    .update(input.trim().toLowerCase())
    .digest("hex");
}

function normalizeKuwaitPhoneForMeta(rawPhone?: string): string | undefined {
  if (!rawPhone) return undefined;
  const digits = rawPhone.replace(/\D/g, "");
  if (!digits) return undefined;
  if (digits.startsWith("965")) return digits;
  if (digits.length === 8) return `965${digits}`;
  return digits;
}

export async function sendPurchaseConversionsApi(
  params: SendPurchaseCapiParams
): Promise<void> {
  if (!PIXEL_ID || !ACCESS_TOKEN) return;

  const userData: Record<string, string | string[]> = {};

  if (params.email) {
    userData.em = [sha256Lower(params.email)];
  }
  const normalizedPhone = normalizeKuwaitPhoneForMeta(params.phone);
  if (normalizedPhone) {
    userData.ph = [sha256Lower(normalizedPhone)];
  }
  if (params.fbp) {
    userData.fbp = params.fbp;
  }
  if (params.fbc) {
    userData.fbc = params.fbc;
  }
  if (params.clientIpAddress) {
    userData.client_ip_address = params.clientIpAddress;
  }
  if (params.clientUserAgent) {
    userData.client_user_agent = params.clientUserAgent;
  }

  const payload: Record<string, unknown> = {
    data: [
      {
        event_name: "Purchase",
        event_time: Math.floor(Date.now() / 1000),
        event_id: params.eventId,
        action_source: "website",
        event_source_url: params.eventSourceUrl,
        user_data: userData,
        custom_data: {
          currency: "USD",
          value: Number(params.valueUsd.toFixed(3)),
          content_ids: params.contentIds,
          content_type: "product",
          num_items: params.numItems,
          order_id: params.eventId,
        },
      },
    ],
  };

  const resolvedTestEventCode =
    params.testEventCode?.trim() || process.env.META_TEST_EVENT_CODE?.trim();
  if (resolvedTestEventCode) {
    payload.test_event_code = resolvedTestEventCode;
  }

  try {
    const endpoint = `https://graph.facebook.com/${GRAPH_API_VERSION}/${PIXEL_ID}/events?access_token=${encodeURIComponent(
      ACCESS_TOKEN
    )}`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      console.error("[Meta CAPI] Purchase send failed:", response.status, errorBody);
    }
  } catch (err: unknown) {
    console.error("[Meta CAPI] Network error:", err);
  }
}