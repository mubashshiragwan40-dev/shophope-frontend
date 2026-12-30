// lib/whatsapp.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const PHONE_NUMBER_ID: string | undefined = process.env.META_WA_PHONE_NUMBER_ID;
const ACCESS_TOKEN: string | undefined = process.env.META_WA_ACCESS_TOKEN;
const GRAPH_VERSION: string =
  process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const ORDER_CONFIRMED_TEMPLATE: string =
  process.env.META_WA_TEMPLATE_ORDER_CONFIRMED || "order_confirmation_kw";
const TEMPLATE_LANG: string = process.env.META_WA_TEMPLATE_LANG || "en";

interface MetaMessageResponse {
  messages?: Array<{ id?: string }>;
}

async function logOrderConfirmationToSupabase(params: {
  waMessageId: string | null;
  recipientWaId: string;
  customerName: string;
  bodyText: string;
  status: "sent" | "failed";
}): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    const { error } = await supabase.from("whatsapp_messages").insert({
      wa_message_id: params.waMessageId,
      phone_number: params.recipientWaId,
      customer_name: params.customerName.trim() || null,
      direction: "outbound",
      message_type: "template",
      body: params.bodyText,
      status: params.status,
    });
    if (error) {
      console.error("[meta-whatsapp] Supabase log failed:", error.message);
    }
  } catch (err: unknown) {
    console.error("[meta-whatsapp] Supabase log error:", err);
  }
}

export async function sendWhatsAppOrderConfirmation(params: {
  phoneWithCode: string;
  customerName: string;
  orderNumber: string;
  totalKd: string;
  area: string;
}): Promise<boolean> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) {
    return false;
  }

  const recipientWaId: string = params.phoneWithCode.replace(/\D/g, "");
  if (!recipientWaId) return false;

  const formattedTotal: string = `KD ${Number(params.totalKd).toFixed(3)}`;
  const bodyText = `[Template: ${ORDER_CONFIRMED_TEMPLATE}] ${params.customerName} | #${params.orderNumber} | ${formattedTotal} | ${params.area}`;

  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipientWaId,
          type: "template",
          template: {
            name: ORDER_CONFIRMED_TEMPLATE,
            language: { code: TEMPLATE_LANG },
            components: [
              {
                type: "body",
                parameters: [
                  { type: "text", text: params.customerName },
                  { type: "text", text: `#${params.orderNumber}` },
                  { type: "text", text: formattedTotal },
                  { type: "text", text: params.area },
                ],
              },
            ],
          },
        }),
        cache: "no-store",
      }
    );

    const data = (await res.json().catch(() => ({}))) as MetaMessageResponse;
    const waMessageId = data.messages?.[0]?.id?.trim() || null;

    if (!res.ok) {
      console.error("[meta-whatsapp] Send failed:", res.status, data);
      await logOrderConfirmationToSupabase({
        waMessageId,
        recipientWaId,
        customerName: params.customerName,
        bodyText,
        status: "failed",
      });
      return false;
    }

    await logOrderConfirmationToSupabase({
      waMessageId,
      recipientWaId,
      customerName: params.customerName,
      bodyText,
      status: "sent",
    });

    return true;
  } catch (err: unknown) {
    console.error("[meta-whatsapp] Request error:", err);
    return false;
  }
}