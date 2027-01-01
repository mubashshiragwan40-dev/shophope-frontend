// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL = process.env.GEMINI_WA_MODEL?.trim() || "gemini-2.5-flash";

const SYSTEM_PROMPT = `You are the friendly WhatsApp sales assistant for "Shop & Hope Kuwait".
Rules:
1. Reply in the same language the customer uses (English, Hinglish, Hindi, or Arabic). Keep replies short, warm, and clear for WhatsApp.
2. When the customer sends a product image, carefully read ALL text printed on the image: product name, price (in KD), available sizes, and colors. Tell them clearly.
3. Track the running list of items the customer wants to order based on the conversation history.
4. Delivery charge rule for Kuwait:
   - Subtotal >= 20.000 KD -> FREE delivery (KD 0.000)
   - Subtotal < 20.000 KD -> Delivery fee is KD 1.000
5. Whenever the customer says they want to order/confirm multiple items, calculate:
   - Each item price
   - Subtotal (KD)
   - Delivery fee (KD 0.000 or KD 1.000)
   - Final Total (KD, always 3 decimals e.g. 15.500 KD)
   Then ask for: Name, Governorate/Area, Block/Street/House (or Google Maps location pin) to confirm the Cash on Delivery (COD) order.
6. Never make up prices or sizes if they are not visible on the image—politely ask the customer or offer to check manually.`;

async function downloadMetaMediaAsBase64(mediaId: string): Promise<{
  base64: string;
  mimeType: string;
} | null> {
  if (!ACCESS_TOKEN) return null;
  try {
    // 1. Get temporary media URL from Meta
    const metaRes = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`,
      {
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
        cache: "no-store",
      }
    );
    if (!metaRes.ok) return null;
    const metaData = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
    };
    if (!metaData.url) return null;

    // 2. Download actual image bytes
    const fileRes = await fetch(metaData.url, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      cache: "no-store",
    });
    if (!fileRes.ok) return null;

    const arrayBuffer = await fileRes.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString("base64");
    return {
      base64,
      mimeType: metaData.mime_type || "image/jpeg",
    };
  } catch (err) {
    console.error("[wa-bot] Media download failed:", err);
    return null;
  }
}

async function sendWhatsAppText(params: {
  to: string;
  customerName: string | null;
  text: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return;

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
        to: params.to,
        type: "text",
        text: { preview_url: false, body: params.text.slice(0, 4096) },
      }),
      cache: "no-store",
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const waMessageId = data.messages?.[0]?.id?.trim() || null;

  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: waMessageId,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: "text",
    body: params.text,
    status: res.ok ? "sent" : "failed",
  });
}

export async function handleAutoBotReply(params: {
  phone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  imageId?: string;
}): Promise<void> {
  if (!GEMINI_API_KEY) return;
  if (params.messageType !== "text" && params.messageType !== "image") return;

  try {
    const supabase = getSupabaseAdmin();

    // Load last 10 messages for context (running cart / order conversation)
    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body")
      .eq("phone_number", params.phone)
      .order("created_at", { ascending: false })
      .limit(10);

    const chronological = (history ?? []).reverse();

    const contents: Array<{
      role: "user" | "model";
      parts: Array<
        | { text: string }
        | { inline_data: { mime_type: string; data: string } }
      >;
    }> = [];

    for (const row of chronological) {
      contents.push({
        role: row.direction === "inbound" ? "user" : "model",
        parts: [{ text: String(row.body || "") }],
      });
    }

    // Build current user turn parts (with image if sent)
    const currentParts: Array<
      { text: string } | { inline_data: { mime_type: string; data: string } }
    > = [];

    if (params.messageType === "image" && params.imageId) {
      const media = await downloadMetaMediaAsBase64(params.imageId);
      if (media) {
        currentParts.push({
          inline_data: {
            mime_type: media.mimeType,
            data: media.base64,
          },
        });
      }
      currentParts.push({
        text:
          params.textBody ||
          "Please read the product name, price (in KD), and available sizes from this image.",
      });
    } else {
      currentParts.push({ text: params.textBody });
    }

    contents.push({ role: "user", parts: currentParts });

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 500,
          },
        }),
        cache: "no-store",
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => "");
      console.error("[wa-bot] Gemini error:", geminiRes.status, errText);
      return;
    }

    const geminiJson = (await geminiRes.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const replyText =
      geminiJson.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    if (!replyText) return;

    await sendWhatsAppText({
      to: params.phone,
      customerName: params.customerName,
      text: replyText,
    });
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
  }
}