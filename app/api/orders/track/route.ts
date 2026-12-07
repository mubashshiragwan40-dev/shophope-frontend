// app/api/orders/track/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  STATUS_LABELS,
  TIMELINE_STEPS,
  type OrderStatus,
  type TimelineStep,
  type TrackedItem,
  type TrackedOrder,
} from "@/lib/orders";

interface DbOrderRow {
  id: number;
  order_number: string;
  status: string;
  currency: string | null;
  subtotal: number | string | null;
  shipping_fee: number | string | null;
  total: number | string | null;
  customer_phone: string | null;
  customer_email: string | null;
  created_at: string;
}

interface DbOrderItemRow {
  order_id: number;
  name: string;
  quantity: number;
  line_total: number | string | null;
}

const ORDER_NUMBER_RE: RegExp = /^[A-Za-z0-9_-]{3,64}$/;
const MAX_CONTACT_LENGTH: number = 120;
const NOT_FOUND_MESSAGE: string =
  "We could not find an order with those details. Please check the order number and the mobile number or email you used at checkout.";

const KNOWN_STATUSES: ReadonlyArray<OrderStatus> = [
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "refunded",
  "failed",
];

function phoneKey(value: string): string {
  const digits: string = value.replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-8) : "";
}

function contactMatches(
  contact: string,
  customer: { email: string | null; phone: string | null }
): boolean {
  const entered: string = contact.trim();

  if (entered.includes("@")) {
    return entered.toLowerCase() === (customer.email ?? "").trim().toLowerCase();
  }

  const enteredPhone: string = phoneKey(entered);
  if (enteredPhone === "") return false;
  return enteredPhone === phoneKey(customer.phone ?? "");
}

function toStatus(raw: string): OrderStatus {
  const normalized = raw.trim().toLowerCase();
  return (KNOWN_STATUSES as ReadonlyArray<string>).includes(normalized)
    ? (normalized as OrderStatus)
    : "processing";
}

function buildTimeline(status: OrderStatus): TimelineStep[] {
  const rank: Record<string, number> = {
    pending: 0,
    "on-hold": 0,
    processing: 1,
    completed: 2,
  };
  const currentIndex: number = rank[status] ?? 1;

  return TIMELINE_STEPS.map((step, index): TimelineStep => ({
    key: step.key,
    label: step.label,
    done: index < currentIndex || (status === "completed" && index === currentIndex),
    current: index === currentIndex && status !== "completed",
  }));
}

function toMoneyString(raw: number | string | null | undefined): string {
  const n = typeof raw === "number" ? raw : parseFloat(String(raw ?? "0"));
  return Number.isFinite(n) ? n.toFixed(3) : "0.000";
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const body: unknown = await request.json().catch(() => null);
    const b = (typeof body === "object" && body !== null ? body : {}) as {
      orderNumber?: unknown;
      contact?: unknown;
    };

    const orderNumber: string =
      typeof b.orderNumber === "string" ? b.orderNumber.trim().replace(/^#/, "") : "";
    const contact: string = typeof b.contact === "string" ? b.contact.trim() : "";

    if (
      !ORDER_NUMBER_RE.test(orderNumber) ||
      contact.length < 5 ||
      contact.length > MAX_CONTACT_LENGTH
    ) {
      return NextResponse.json(
        { error: "Please enter a valid order number and mobile number or email." },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    let { data: orderRow, error: orderErr } = await supabase
      .from("orders")
      .select(
        "id, order_number, status, currency, subtotal, shipping_fee, total, customer_phone, customer_email, created_at"
      )
      .ilike("order_number", orderNumber)
      .maybeSingle();

    if (!orderRow && !orderErr && /^\d{1,12}$/.test(orderNumber)) {
      const byId = await supabase
        .from("orders")
        .select(
          "id, order_number, status, currency, subtotal, shipping_fee, total, customer_phone, customer_email, created_at"
        )
        .eq("id", Number(orderNumber))
        .maybeSingle();
      orderRow = byId.data;
      orderErr = byId.error;
    }

    if (orderErr) {
      throw new Error(orderErr.message || "Failed to look up order.");
    }

    const order = orderRow as DbOrderRow | null;
    if (
      !order ||
      !contactMatches(contact, {
        email: order.customer_email,
        phone: order.customer_phone,
      })
    ) {
      return NextResponse.json({ error: NOT_FOUND_MESSAGE }, { status: 404 });
    }

    const { data: itemRows, error: itemsErr } = await supabase
      .from("order_items")
      .select("order_id, name, quantity, line_total")
      .eq("order_id", order.id);

    if (itemsErr) {
      throw new Error(itemsErr.message || "Failed to load order items.");
    }

    const items: TrackedItem[] = ((itemRows ?? []) as DbOrderItemRow[]).map((item) => ({
      name: item.name,
      quantity: Number(item.quantity) || 1,
      total: toMoneyString(item.line_total),
    }));

    const status: OrderStatus = toStatus(order.status);
    const tracked: TrackedOrder = {
      orderNumber: String(order.order_number),
      status,
      statusLabel: STATUS_LABELS[status],
      dateCreated: order.created_at,
      total: toMoneyString(order.total),
      currency: order.currency || "KWD",
      shippingTotal: toMoneyString(order.shipping_fee),
      items,
      trackingNumber: null,
      carrier: null,
      trackingUrl: null,
      timeline: buildTimeline(status),
    };

    return NextResponse.json(tracked, { status: 200 });
  } catch (err: unknown) {
    console.error("[track] Unexpected error:", err);
    return NextResponse.json({ error: "Unable to track order." }, { status: 500 });
  }
}