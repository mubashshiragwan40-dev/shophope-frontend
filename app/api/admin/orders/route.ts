// app/api/admin/orders/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { sendCustomerOrderConfirmationEmail } from "@/lib/order-email";
import { DELIVERY_FEE_KD } from "@/lib/orders";

const COOKIE_NAME = "shophope_admin_session";

function isAuthorized(request: Request): boolean {
  const secret = process.env.ADMIN_IMPORT_TOKEN;
  if (!secret) return false;
  const authHeader = request.headers.get("authorization") || "";
  const tokenHeader = request.headers.get("x-admin-token") || "";
  if (authHeader === `Bearer ${secret}` || tokenHeader === secret) return true;

  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1 && part.slice(0, idx).trim() === COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim()) === secret;
    }
  }
  return false;
}

function toMoney(val: unknown): number {
  const n = typeof val === "number" ? val : parseFloat(String(val ?? "0"));
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(3)) : 0;
}

async function sendStatusUpdateEmail(params: {
  orderNumber: string;
  customerEmail?: string | null;
  customerName: string;
  status: string;
  totalKd: number;
  locationPinUrl?: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const email = (params.customerEmail || "").trim();
  if (!apiKey || !email || email.endsWith("@no-reply.shophope.online")) return;

  const statusTextMap: Record<string, string> = {
    pending: "Pending",
    processing: "Processing",
    "out-for-delivery": "Out for Delivery",
    completed: "Delivered",
    cancelled: "Cancelled",
  };
  const label = statusTextMap[params.status] || params.status;
  const fromEmail = (
    process.env.ORDER_FROM_EMAIL || "Shop & Hope Orders <orders@shophope.online>"
  ).trim();

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e9ecef;border-radius:10px;overflow:hidden;">
      <div style="background:#e91e63;color:#fff;padding:16px 20px;">
        <h2 style="margin:0;font-size:18px;">Order #${params.orderNumber} — ${label}</h2>
      </div>
      <div style="padding:20px;font-size:14px;color:#212529;line-height:1.6;">
        <p>Hi <strong>${params.customerName}</strong>,</p>
        <p>Your Shop &amp; Hope order <strong>#${params.orderNumber}</strong> (Total: <strong>KD ${params.totalKd.toFixed(3)}</strong>) status is now: <strong>${label}</strong>.</p>
        ${
          params.locationPinUrl
            ? `<p>Saved Delivery Pin: <a href="${params.locationPinUrl}">${params.locationPinUrl}</a></p>`
            : ""
        }
        <p>Track anytime at <a href="https://www.shophope.online/orders">https://www.shophope.online/orders</a>.</p>
      </div>
    </div>
  `;

  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [email],
      subject: `Order #${params.orderNumber} Update: ${label} — Shop & Hope`,
      html,
      text: `Order #${params.orderNumber} status is now ${label}. Total: KD ${params.totalKd.toFixed(3)}. Track: https://www.shophope.online/orders`,
    }),
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: orders, error: ordErr } = await supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(250);

    if (ordErr) throw new Error(ordErr.message);

    const orderIds = (orders || []).map((o: { id: number }) => o.id);
    const itemsByOrder = new Map<number, unknown[]>();

    if (orderIds.length > 0) {
      const { data: items } = await supabase
        .from("order_items")
        .select("*")
        .in("order_id", orderIds);

      for (const item of items || []) {
        const oid = Number((item as { order_id: number }).order_id);
        const list = itemsByOrder.get(oid) || [];
        list.push(item);
        itemsByOrder.set(oid, list);
      }
    }

    const enriched = (orders || []).map((o: Record<string, unknown>) => ({
      ...o,
      items: itemsByOrder.get(Number(o.id)) || [],
    }));

    const todayStr = new Date().toISOString().slice(0, 10);
    let todayOrders = 0;
    let pendingProcessing = 0;
    let todayRevenueKd = 0;
    let deliveredCount = 0;
    let cancelledCount = 0;

    for (const o of enriched as Array<Record<string, unknown>>) {
      const created = String(o.created_at || "").slice(0, 10);
      const status = String(o.status || "").toLowerCase();
      const total = toMoney(o.total);

      if (created === todayStr) {
        todayOrders += 1;
        if (status !== "cancelled") todayRevenueKd = Number((todayRevenueKd + total).toFixed(3));
      }
      if (status === "pending" || status === "processing" || status === "out-for-delivery") {
        pendingProcessing += 1;
      }
      if (status === "completed") deliveredCount += 1;
      if (status === "cancelled") cancelledCount += 1;
    }

    return NextResponse.json({
      orders: enriched,
      stats: {
        todayOrders,
        pendingProcessing,
        todayRevenueKd,
        deliveredCount,
        cancelledCount,
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load orders." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      customerName: string;
      customerPhone: string;
      customerEmail?: string;
      governorate: string;
      area: string;
      block: string;
      street: string;
      building: string;
      notes?: string;
      discountKd?: number;
      shippingFeeKd?: number;
      items: Array<{ name: string; quantity: number; unitPrice: number; sku?: string }>;
      sendConfirmationEmail?: boolean;
    };

    if (!body.customerName?.trim() || !body.customerPhone?.trim() || !body.items?.length) {
      return NextResponse.json(
        { error: "Customer name, phone, and at least one item are required." },
        { status: 400 }
      );
    }

    const rawSubtotal = body.items.reduce(
      (sum, it) => sum + toMoney(it.unitPrice) * Math.max(1, Number(it.quantity || 1)),
      0
    );
    const discount = toMoney(body.discountKd ?? 0);
    const subtotal = Math.max(0, Number((rawSubtotal - discount).toFixed(3)));
    const shippingFee =
      body.shippingFeeKd !== undefined ? toMoney(body.shippingFeeKd) : toMoney(DELIVERY_FEE_KD);
    const total = Number((subtotal + shippingFee).toFixed(3));

    const orderNumber = `SH-${Date.now().toString().slice(-4)}${Math.floor(10 + Math.random() * 90)}`;
    const shippingAddress = {
      address_1: `Block ${body.block || "-"}, Street ${body.street || "-"}, Building ${body.building || "-"}`,
      city: body.area || "",
      state: body.governorate || "",
      country: "KW",
      source: "manual_admin",
    };

    const supabase = getSupabaseAdmin();
    const { data: created, error: insErr } = await supabase
      .from("orders")
      .insert({
        order_number: orderNumber,
        status: "processing",
        currency: "KWD",
        subtotal,
        shipping_fee: shippingFee,
        total,
        payment_method: "cod",
        payment_method_title: "Cash on delivery (Manual)",
        customer_name: body.customerName.trim(),
        customer_phone: body.customerPhone.trim(),
        customer_email: body.customerEmail?.trim() || "manual@no-reply.shophope.online",
        shipping_address: shippingAddress,
        notes: [
          body.notes?.trim() || "",
          discount > 0 ? `Discount: KD ${discount.toFixed(3)}` : "",
        ]
          .filter(Boolean)
          .join(" | "),
      })
      .select("*")
      .single();

    if (insErr || !created) {
      throw new Error(insErr?.message || "Failed to create manual order.");
    }

    const lineRows = body.items.map((it) => {
      const qty = Math.max(1, Number(it.quantity || 1));
      const unit = toMoney(it.unitPrice);
      return {
        order_id: created.id,
        product_id: null,
        variation_id: null,
        sku: it.sku?.trim() || null,
        name: it.name.trim(),
        image_url: null,
        quantity: qty,
        unit_price: unit,
        line_total: Number((unit * qty).toFixed(3)),
      };
    });

    await supabase.from("order_items").insert(lineRows);

    if (body.sendConfirmationEmail && body.customerEmail?.trim()) {
      await sendCustomerOrderConfirmationEmail({
        orderNumber: String(created.order_number),
        customerName: body.customerName.trim(),
        customerPhone: body.customerPhone.trim(),
        customerEmail: body.customerEmail.trim(),
        governorate: body.governorate || "Kuwait",
        area: body.area || "",
        addressLine1: shippingAddress.address_1,
        subtotal,
        shippingFee,
        total,
        items: lineRows,
      }).catch(() => {});
    }

    return NextResponse.json({ success: true, order: { ...created, items: lineRows } }, { status: 201 });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Manual order error." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      id: number;
      status?: string;
      locationPinUrl?: string;
      notes?: string;
      discountKd?: number;
      shippingAddress?: Record<string, unknown>;
      items?: Array<{ id?: number; name: string; quantity: number; unit_price: number; sku?: string | null }>;
    };

    if (!body.id) {
      return NextResponse.json({ error: "Order id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: fetchErr } = await supabase
      .from("orders")
      .select("*")
      .eq("id", body.id)
      .single();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    let nextSubtotal = toMoney(existing.subtotal);
    const nextShipping = toMoney(existing.shipping_fee);

    if (Array.isArray(body.items)) {
      await supabase.from("order_items").delete().eq("order_id", body.id);
      const freshLines = body.items.map((it) => {
        const qty = Math.max(1, Number(it.quantity || 1));
        const unit = toMoney(it.unit_price);
        return {
          order_id: body.id,
          product_id: null,
          variation_id: null,
          sku: it.sku || null,
          name: it.name,
          image_url: null,
          quantity: qty,
          unit_price: unit,
          line_total: Number((unit * qty).toFixed(3)),
        };
      });
      await supabase.from("order_items").insert(freshLines);
      const itemsSum = freshLines.reduce((acc, r) => acc + r.line_total, 0);
      const disc = toMoney(body.discountKd ?? 0);
      nextSubtotal = Math.max(0, Number((itemsSum - disc).toFixed(3)));
    } else if (body.discountKd !== undefined) {
      const { data: currentItems } = await supabase
        .from("order_items")
        .select("line_total")
        .eq("order_id", body.id);
      const itemsSum = (currentItems || []).reduce(
        (acc, r: { line_total?: number | string | null }) => acc + toMoney(r.line_total),
        0
      );
      nextSubtotal = Math.max(0, Number((itemsSum - toMoney(body.discountKd)).toFixed(3)));
    }

    const nextTotal = Number((nextSubtotal + nextShipping).toFixed(3));
    const currentAddr =
      typeof existing.shipping_address === "object" && existing.shipping_address !== null
        ? (existing.shipping_address as Record<string, unknown>)
        : {};

    const updatedAddr = {
      ...currentAddr,
      ...(body.shippingAddress || {}),
      ...(body.locationPinUrl !== undefined ? { location_pin_url: body.locationPinUrl.trim() } : {}),
    };

    const nextStatus = body.status ? body.status.trim() : String(existing.status);
    const { data: updatedOrder, error: updErr } = await supabase
      .from("orders")
      .update({
        status: nextStatus,
        subtotal: nextSubtotal,
        total: nextTotal,
        notes: body.notes !== undefined ? body.notes : existing.notes,
        shipping_address: updatedAddr,
      })
      .eq("id", body.id)
      .select("*")
      .single();

    if (updErr || !updatedOrder) {
      throw new Error(updErr?.message || "Failed to update order.");
    }

    if (body.status && body.status !== existing.status) {
      await sendStatusUpdateEmail({
        orderNumber: String(updatedOrder.order_number),
        customerEmail: String(updatedOrder.customer_email || ""),
        customerName: String(updatedOrder.customer_name || "Customer"),
        status: nextStatus,
        totalKd: toMoney(updatedOrder.total),
        locationPinUrl: String(updatedAddr.location_pin_url || ""),
      }).catch(() => {});
    }

    return NextResponse.json({ success: true, order: updatedOrder });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Update failed." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = Number(searchParams.get("id") || 0);
    if (!id) {
      return NextResponse.json({ error: "Valid order id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    await supabase.from("order_items").delete().eq("order_id", id);
    const { error } = await supabase.from("orders").delete().eq("id", id);
    if (error) throw new Error(error.message);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete order." },
      { status: 500 }
    );
  }
}