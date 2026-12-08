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

export interface LowStockAlertEntry {
  kind: "product" | "variation";
  name: string;
  sku: string;
  stockQty: number;
}

const ORDER_TRACK_URL = "https://www.shophope.online/orders";

export function cleanPlainText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\\n/g, "\n")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\r\n/g, "\n")
    .trim();
}

function escapeHtml(text: string): string {
  return cleanPlainText(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isDeliverableCustomerEmail(email?: string): boolean {
  if (!email) return false;
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || trimmed.endsWith("@no-reply.shophope.online")) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function normalizeWaPhoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("00965") && digits.length === 13) return digits.slice(2);
  if (digits.startsWith("965") && digits.length === 11) return digits;
  if (/^[569]\d{7}$/.test(digits)) return `965${digits}`;
  return digits;
}

function buildWhatsAppAskLocationUrl(
  phone: string,
  orderNumber: string,
  customerName: string
): string | null {
  const waDigits = normalizeWaPhoneDigits(phone);
  if (!waDigits) return null;

  const cleanOrder = cleanPlainText(orderNumber);
  const cleanName = cleanPlainText(customerName);
  const message = `Hello ${cleanName || "Customer"}, thank you for your order #${cleanOrder} at Shop & Hope. Could you please share your exact WhatsApp/Google Maps location pin for delivery?`;

  return `https://wa.me/${waDigits}?text=${encodeURIComponent(message)}`;
}

function buildItemsTableHtml(items: OrderEmailItem[]): string {
  return items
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
}

function buildItemsPlainText(items: OrderEmailItem[]): string {
  return items
    .map((item) => {
      const cleanName = cleanPlainText(item.name);
      const skuPart = item.sku ? ` (${cleanPlainText(item.sku)})` : "";
      return `- ${cleanName}${skuPart} × ${item.quantity} = KD ${item.line_total.toFixed(3)}`;
    })
    .join("\n");
}

async function postResendEmail(params: {
  apiKey: string;
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: params.from,
      to: params.to,
      subject: params.subject,
      html: params.html,
      text: params.text,
      ...(params.replyTo ? { reply_to: params.replyTo } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}

export async function sendNewOrderAdminEmail(payload: NewOrderEmailPayload): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const toEmail = (
    process.env.ORDER_NOTIFY_EMAIL ||
    process.env.ADMIN_EMAIL ||
    "mubashshiragwan40@gmail.com"
  ).trim();
  const fromEmail = (
    process.env.ORDER_FROM_EMAIL || "Shop & Hope Orders <orders@shophope.online>"
  ).trim();

  if (!apiKey || !toEmail) {
    console.warn("[order-email] RESEND_API_KEY or ORDER_NOTIFY_EMAIL missing; skipping admin email.");
    return;
  }

  const cleanOrderNumber = cleanPlainText(payload.orderNumber);
  const cleanCustomerName = cleanPlainText(payload.customerName);
  const cleanCustomerPhone = cleanPlainText(payload.customerPhone);
  const cleanCustomerEmail = isDeliverableCustomerEmail(payload.customerEmail)
    ? cleanPlainText(payload.customerEmail!)
    : "";
  const cleanGovernorate = cleanPlainText(payload.governorate);
  const cleanArea = cleanPlainText(payload.area);
  const cleanAddressLine1 = cleanPlainText(payload.addressLine1);
  const cleanAddressLine2 = payload.addressLine2 ? cleanPlainText(payload.addressLine2) : "";
  const cleanNotes = payload.notes ? cleanPlainText(payload.notes) : "";

  const safeOrderNumber = escapeHtml(cleanOrderNumber);
  const safeCustomerName = escapeHtml(cleanCustomerName);
  const safeCustomerPhone = escapeHtml(cleanCustomerPhone);
  const safeCustomerEmail = cleanCustomerEmail ? escapeHtml(cleanCustomerEmail) : "";
  const safeGovernorate = escapeHtml(cleanGovernorate);
  const safeArea = escapeHtml(cleanArea);
  const safeAddressLine1 = escapeHtml(cleanAddressLine1);
  const safeAddressLine2 = cleanAddressLine2 ? escapeHtml(cleanAddressLine2) : "";
  const safeNotes = cleanNotes ? escapeHtml(cleanNotes).replace(/\n/g, "<br/>") : "";

  const whatsappUrl = buildWhatsAppAskLocationUrl(
    cleanCustomerPhone,
    cleanOrderNumber,
    cleanCustomerName
  );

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
          <tbody>${buildItemsTableHtml(payload.items)}</tbody>
        </table>

        <div style="margin-top:16px;text-align:right;font-size:14px;line-height:1.7;">
          <div>Subtotal: <strong>KD ${payload.subtotal.toFixed(3)}</strong></div>
          <div>Delivery: <strong>KD ${payload.shippingFee.toFixed(3)}</strong></div>
          <div style="font-size:16px;color:#e91e63;">Total (COD): <strong>KD ${payload.total.toFixed(3)}</strong></div>
        </div>
      </div>
    </div>
  `;

  const text = [
    `New Order Received: #${cleanOrderNumber} (Shop & Hope Kuwait - Cash on Delivery)`,
    "",
    `Customer: ${cleanCustomerName}`,
    `WhatsApp / Mobile: ${cleanCustomerPhone}`,
    cleanCustomerEmail ? `Email: ${cleanCustomerEmail}` : "",
    `Governorate / Area: ${cleanGovernorate} - ${cleanArea}`,
    `Address: ${cleanAddressLine1}${cleanAddressLine2 ? `, ${cleanAddressLine2}` : ""}`,
    cleanNotes ? `Notes: ${cleanNotes}` : "",
    whatsappUrl ? `WhatsApp Link: ${whatsappUrl}` : "",
    "",
    "Order Items:",
    buildItemsPlainText(payload.items),
    "",
    `Subtotal: KD ${payload.subtotal.toFixed(3)}`,
    `Delivery: KD ${payload.shippingFee.toFixed(3)}`,
    `Total (COD): KD ${payload.total.toFixed(3)}`,
  ]
    .filter(Boolean)
    .join("\n");

  await postResendEmail({
    apiKey,
    from: fromEmail,
    to: [toEmail],
    subject: `[Shop & Hope] New Order #${cleanOrderNumber} — KD ${payload.total.toFixed(3)}`,
    html,
    text,
  });
}

export async function sendCustomerOrderConfirmationEmail(payload: NewOrderEmailPayload): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey || !isDeliverableCustomerEmail(payload.customerEmail)) {
    return;
  }

  const customerEmail = payload.customerEmail!.trim();
  const fromEmail = (
    process.env.ORDER_FROM_EMAIL || "Shop & Hope Orders <orders@shophope.online>"
  ).trim();
  const replyTo = (process.env.SUPPORT_REPLY_EMAIL || "customercare@shophope.online").trim();

  const cleanOrderNumber = cleanPlainText(payload.orderNumber);
  const cleanCustomerName = cleanPlainText(payload.customerName);
  const cleanCustomerPhone = cleanPlainText(payload.customerPhone);
  const cleanGovernorate = cleanPlainText(payload.governorate);
  const cleanArea = cleanPlainText(payload.area);
  const cleanAddressLine1 = cleanPlainText(payload.addressLine1);
  const cleanAddressLine2 = payload.addressLine2 ? cleanPlainText(payload.addressLine2) : "";

  const safeOrderNumber = escapeHtml(cleanOrderNumber);
  const safeCustomerName = escapeHtml(cleanCustomerName);
  const safeCustomerPhone = escapeHtml(cleanCustomerPhone);
  const safeGovernorate = escapeHtml(cleanGovernorate);
  const safeArea = escapeHtml(cleanArea);
  const safeAddressLine1 = escapeHtml(cleanAddressLine1);
  const safeAddressLine2 = cleanAddressLine2 ? escapeHtml(cleanAddressLine2) : "";

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#212529;border:1px solid #e9ecef;border-radius:10px;overflow:hidden;">
      <div style="background:#e91e63;color:#ffffff;padding:18px 20px;">
        <h2 style="margin:0;font-size:19px;">Order Confirmed — #${safeOrderNumber}</h2>
        <p style="margin:4px 0 0;font-size:13px;opacity:0.95;">Thank you for shopping with Shop &amp; Hope Kuwait</p>
      </div>
      <div style="padding:20px;">
        <p style="margin-top:0;font-size:14px;line-height:1.6;">
          Hi <strong>${safeCustomerName}</strong>,<br/>
          We have received your Cash on Delivery order <strong>#${safeOrderNumber}</strong> and are preparing it for delivery.
        </p>

        <div style="margin:0 0 18px;">
          <a href="${escapeHtml(ORDER_TRACK_URL)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#e91e63;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:6px;">
            Track Your Order
          </a>
        </div>

        <h3 style="font-size:14px;border-bottom:1px solid #dee2e6;padding-bottom:6px;">Delivery Details</h3>
        <p style="font-size:13px;line-height:1.6;margin:6px 0 18px;">
          <strong>Phone / WhatsApp:</strong> ${safeCustomerPhone}<br/>
          <strong>Governorate / Area:</strong> ${safeGovernorate} — ${safeArea}<br/>
          <strong>Address:</strong> ${safeAddressLine1}${safeAddressLine2 ? `, ${safeAddressLine2}` : ""}
        </p>

        <h3 style="font-size:14px;border-bottom:1px solid #dee2e6;padding-bottom:6px;">Order Summary</h3>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#f8f9fa;text-align:left;">
              <th style="padding:8px;">Product</th>
              <th style="padding:8px;text-align:center;">Qty</th>
              <th style="padding:8px;text-align:right;">Total</th>
            </tr>
          </thead>
          <tbody>${buildItemsTableHtml(payload.items)}</tbody>
        </table>

        <div style="margin-top:16px;text-align:right;font-size:14px;line-height:1.7;">
          <div>Subtotal: <strong>KD ${payload.subtotal.toFixed(3)}</strong></div>
          <div>Delivery: <strong>KD ${payload.shippingFee.toFixed(3)}</strong></div>
          <div style="font-size:16px;color:#e91e63;">Total (Cash on Delivery): <strong>KD ${payload.total.toFixed(3)}</strong></div>
        </div>

        <p style="margin-top:20px;padding-top:14px;border-top:1px solid #e9ecef;font-size:12px;color:#6c757d;line-height:1.6;">
          Track your order anytime at ${escapeHtml(ORDER_TRACK_URL)} or WhatsApp us at +965 99429456.
        </p>
      </div>
    </div>
  `;

  const text = [
    `Order Confirmed - #${cleanOrderNumber} (Shop & Hope Kuwait)`,
    "",
    `Hi ${cleanCustomerName},`,
    `We have received your Cash on Delivery order #${cleanOrderNumber} and are preparing it for delivery.`,
    `Track Your Order: ${ORDER_TRACK_URL}`,
    "",
    "Delivery Details:",
    `Phone / WhatsApp: ${cleanCustomerPhone}`,
    `Governorate / Area: ${cleanGovernorate} - ${cleanArea}`,
    `Address: ${cleanAddressLine1}${cleanAddressLine2 ? `, ${cleanAddressLine2}` : ""}`,
    "",
    "Order Summary:",
    buildItemsPlainText(payload.items),
    "",
    `Subtotal: KD ${payload.subtotal.toFixed(3)}`,
    `Delivery: KD ${payload.shippingFee.toFixed(3)}`,
    `Total (Cash on Delivery): KD ${payload.total.toFixed(3)}`,
    "",
    "Need help? WhatsApp us at +965 99429456.",
  ].join("\n");

  await postResendEmail({
    apiKey,
    from: fromEmail,
    to: [customerEmail],
    replyTo,
    subject: `Order Confirmation #${cleanOrderNumber} — Shop & Hope`,
    html,
    text,
  });
}

export async function sendLowStockAlertEmail(
  orderNumber: string,
  alerts: LowStockAlertEntry[]
): Promise<void> {
  if (alerts.length === 0) return;
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const toEmail = (
    process.env.ORDER_NOTIFY_EMAIL ||
    process.env.ADMIN_EMAIL ||
    "mubashshiragwan40@gmail.com"
  ).trim();
  const fromEmail = (
    process.env.ORDER_FROM_EMAIL || "Shop & Hope Orders <orders@shophope.online>"
  ).trim();

  if (!apiKey || !toEmail) return;

  const listHtml = alerts
    .map(
      (a) =>
        `<li style="margin-bottom:6px;"><strong>${escapeHtml(a.name)}</strong> (${escapeHtml(a.sku)}) — <span style="color:#c53030;font-weight:bold;">Stock left: ${a.stockQty}</span></li>`
    )
    .join("");

  const listText = alerts
    .map((a) => `- ${cleanPlainText(a.name)} (${cleanPlainText(a.sku)}): Stock left = ${a.stockQty}`)
    .join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #feb2b2;border-radius:10px;overflow:hidden;">
      <div style="background:#c53030;color:#fff;padding:14px 20px;">
        <h2 style="margin:0;font-size:17px;">Low Stock Alert (Stock ≤ 2)</h2>
      </div>
      <div style="padding:18px;font-size:13px;color:#212529;line-height:1.6;">
        <p>After Order <strong>#${escapeHtml(orderNumber)}</strong>, the following items reached stock ≤ 2:</p>
        <ul>${listHtml}</ul>
        <p><a href="https://www.shophope.online/admin">Open Admin Panel</a> to restock or hide variants.</p>
      </div>
    </div>
  `;

  await postResendEmail({
    apiKey,
    from: fromEmail,
    to: [toEmail],
    subject: `[Low Stock Alert] Order #${cleanPlainText(orderNumber)} — ${alerts.length} item(s) low`,
    html,
    text: `Low Stock Alert after Order #${cleanPlainText(orderNumber)}:\n${listText}`,
  });
}