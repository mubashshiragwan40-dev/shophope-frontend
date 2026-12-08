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

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function escapeHtml(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildWhatsAppAskLocationUrl(phone: string, orderNumber: string, customerName: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;

  const cleanOrder = decodeHtmlEntities(orderNumber).trim();
  const cleanName = decodeHtmlEntities(customerName).trim();
  const message = `Hello ${cleanName || "Customer"}, thank you for your order #${cleanOrder} at Shop & Hope. Could you please share your exact WhatsApp/Google Maps location pin for delivery?`;

  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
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

  const safeOrderNumber = escapeHtml(payload.orderNumber);
  const safeCustomerName = escapeHtml(payload.customerName);
  const safeCustomerPhone = escapeHtml(payload.customerPhone);
  const safeCustomerEmail = payload.customerEmail ? escapeHtml(payload.customerEmail) : "";
  const safeGovernorate = escapeHtml(payload.governorate);
  const safeArea = escapeHtml(payload.area);
  const safeAddressLine1 = escapeHtml(payload.addressLine1);
  const safeAddressLine2 = payload.addressLine2 ? escapeHtml(payload.addressLine2) : "";
  const safeNotes = payload.notes ? escapeHtml(payload.notes) : "";

  const whatsappUrl = buildWhatsAppAskLocationUrl(
    payload.customerPhone,
    payload.orderNumber,
    payload.customerName
  );

  const itemsRowsHtml = payload.items
    .map((item) => {
      const safeName = escapeHtml(item.name);
      const safeSku = item.sku ? escapeHtml(item.sku) : "";
      const safeImage = item.image_url ? escapeHtml(item.image_url) : "";

      return `
        <tr>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;">
            <table cellpadding="0" cellspacing="0" border="0">
              <tr>
                ${
                  safeImage
                    ? `<td style="padding-right:10px;vertical-align:top;">
                        <img src="${safeImage}" alt="${safeName}" width="56" height="56" style="width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid #dee2e6;display:block;" />
                      </td>`
                    : ""
                }
                <td style="vertical-align:middle;">
                  <div style="font-weight:600;color:#212529;">${safeName}</div>
                  ${safeSku ? `<div style="font-size:12px;color:#6c757d;margin-top:2px;">(${safeSku})</div>` : ""}
                </td>
              </tr>
            </table>
          </td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;text-align:center;vertical-align:middle;">×${item.quantity}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e9ecef;text-align:right;vertical-align:middle;white-space:nowrap;">KD ${item.line_total.toFixed(3)}</td>
        </tr>`;
    })
    .join("");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#212529;border:1px solid #e9ecef;border-radius:10px;overflow:hidden;">
      <div style="background:#e91e63;color:#ffffff;padding:16px 20px;">
        <h2 style="margin:0;font-size:18px;">New Order Received: #${safeOrderNumber}</h2>
        <p style="margin:4px 0 0;font-size:13px;opacity:0.95;">Shop &amp; Hope Kuwait · Cash on Delivery</p>
      </div>
      <div style="padding:20px;">
        <p style="margin-top:0;font-size:14px;">You have received a new order from <strong>${safeCustomerName}</strong>.</p>
        
        <h3 style="font-size:14px;border-bottom:1px solid #dee2e6;padding-bottom:6px;">Customer &amp; Delivery Address</h3>
        <p style="font-size:13px;line-height:1.6;margin:6px 0 12px;">
          <strong>Name:</strong> ${safeCustomerName}<br/>
          <strong>WhatsApp / Mobile:</strong> ${safeCustomerPhone}<br/>
          ${safeCustomerEmail ? `<strong>Email:</strong> ${safeCustomerEmail}<br/>` : ""}
          <strong>Governorate / Area:</strong> ${safeGovernorate} — ${safeArea}<br/>
          <strong>Address:</strong> ${safeAddressLine1}${safeAddressLine2 ? `, ${safeAddressLine2}` : ""}<br/>
          ${safeNotes ? `<strong>Notes:</strong> ${safeNotes}` : ""}
        </p>

        ${
          whatsappUrl
            ? `<div style="margin:0 0 18px;">
                <a href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#25D366;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 16px;border-radius:6px;">
                  Chat on WhatsApp &amp; Ask Location
                </a>
              </div>`
            : ""
        }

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
      subject: `[Shop & Hope] New Order #${decodeHtmlEntities(payload.orderNumber)} — KD ${payload.total.toFixed(3)}`,
      html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}