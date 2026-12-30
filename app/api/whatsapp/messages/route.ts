// app/api/whatsapp/messages/route.ts
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const phone = (searchParams.get("phone") ?? "").replace(/\D/g, "");

  try {
    const supabase = getSupabaseAdmin();

    if (phone) {
      const { data, error } = await supabase
        .from("whatsapp_messages")
        .select("*")
        .eq("phone_number", phone)
        .order("created_at", { ascending: true })
        .limit(300);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ messages: data ?? [] }, { status: 200 });
    }

    const { data, error } = await supabase
      .from("whatsapp_messages")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(1000);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ messages: data ?? [] }, { status: 200 });
  } catch (err: unknown) {
    console.error("[wa-messages] Error:", err);
    return NextResponse.json(
      { error: "Failed to load WhatsApp messages." },
      { status: 500 }
    );
  }
}