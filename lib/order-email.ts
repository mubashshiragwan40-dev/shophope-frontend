// lib/order-email.ts
interface OrderEmailItem {
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  sku?: string | null;
  image_url?: string | null;
}

interface NewOrderEmailPayload {
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  governorate: string;
  area: string;
  addressLine1: string;
  addressLine2?: string;
  notes?: string;
  subtotal: number;
  shippingFee: number;
  total: number;
  items: OrderEmailItem[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function sendNewOrderAdminEmail(payload: NewOrderEmailPayload): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const toEmail = (process.env.ORDER_NOTIFY_EMAIL || "mubashshiragwan40@gmail.com").trim();
  const fromEmail = (
    process.env.ORDER_FROM_EMAIL || "Shop & Hope Orders <onboarding@resend.dev>"
  ).trim();

  if (!apiKey || !toEmail) {
    console.warn("[order-email] RESEND_API_KEY or ORDER_NOTIFY_EMAIL missing; skipping email.");
    return;
  }

  const itemsRowsHtml = payload.items
    .map(
      (item) => `
        <tr>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;">
            <table cellpadding="0" cellspacing="0" border="0">
              <tr>
                ${
                  item.image_url
                    ? `<td style="padding-right:10px;vertical-align:top;">
                        <img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" width="56" height="56" style="width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid #dee2e6;display:block;" />
                      </td>`
                    : ""
                }
                <td style="vertical-align:middle;">
                  <div style="font-weight:600;color:#212529;">${escapeHtml(item.name)}</div>
                  ${item.sku ? `<div style="font-size:12px;color:#6c757d;margin-top:2px;">(${escapeHtml(item.sku)})</div>` : ""}
                </td>
              </tr>
            </table>
          </td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;text-align:center;vertical-align:middle;">×${item.quantity}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;text-align:right;vertical-align:middle;white-space:nowrap;">KD ${item.line_total.toFixed(3)}</td>
        </tr>`
    )
    .join("");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#212529;border:1px solid #e9ecef;border-radius:10px;overflow:hidden;">
      <div style="background:#e91e63;color:#ffffff;padding:16px 20px;">
        <h2 style="margin:0;font-size:18px;">New Order Received: #${escapeHtml(payload.orderNumber)}</h2>
        <p style="margin:4px 0 0;font-size:13px;opacity:0.95;">Shop &amp; Hope Kuwait · Cash on Delivery</p>
      </div>
      <div style="padding:20px;">
        <p style="margin-top:0;font-size:14px;">You have received a new order from <strong>${escapeHtml(payload.customerName)}</strong>.</p>
        
        <h3 style="font-size:14px;border-bottom:1px solid #dee2e6;padding-bottom:6px;">Customer &amp; Delivery Address</h3>
        <p style="font-size:13px;line-height:1.6;margin:6px 0 16px;">
          <strong>Name:</strong> ${escapeHtml(payload.customerName)}<br/>
          <strong>WhatsApp / Mobile:</strong> ${escapeHtml(payload.customerPhone)}<br/>
          ${payload.customerEmail ? `<strong>Email:</strong> ${escapeHtml(payload.customerEmail)}<br/>` : ""}
          <strong>Governorate / Area:</strong> ${escapeHtml(payload.governorate)} — ${escapeHtml(payload.area)}<br/>
          <strong>Address:</strong> ${escapeHtml(payload.addressLine1)}${payload.addressLine2 ? `, ${escapeHtml(payload.addressLine2)}` : ""}<br/>
          ${payload.notes ? `<strong>Notes:</strong> ${escapeHtml(payload.notes)}` : ""}
        </p>

        <h3 style="font-size:14px;border-bottom:1px solid #dee2e6;padding-bottom:6px;">Order Items</h3>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#f8f9fa;text-align:left;">
              <th style="padding:8px;">Product</th>
              <th style="padding:8px;text-align:center;">Qty</th>
              <th style="padding:8px;text-align:right;">Total</th>
            </tr>
          </thead>
          <tbody>${itemsRowsHtml}</tbody>
        </table>

        <div style="margin-top:16px;text-align:right;font-size:14px;line-height:1.7;">
          <div>Subtotal: <strong>KD ${payload.subtotal.toFixed(3)}</strong></div>
          <div>Delivery: <strong>KD ${payload.shippingFee.toFixed(3)}</strong></div>
          <div style="font-size:16px;color:#e91e63;">Total (COD): <strong>KD ${payload.total.toFixed(3)}</strong></div>
        </div>
      </div>
    </div>
  `;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      subject: `[Shop & Hope] New Order #${payload.orderNumber} — KD ${payload.total.toFixed(3)}`,
      html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}
