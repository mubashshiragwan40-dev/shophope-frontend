// app/api/admin/auth/route.ts
import { NextResponse } from "next/server";

const COOKIE_NAME = "shophope_admin_session";

function readToken(request: Request): string {
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1 && part.slice(0, idx).trim() === COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return "";
}

export async function GET(request: Request): Promise<NextResponse> {
  const secret = process.env.ADMIN_IMPORT_TOKEN || "";
  const current = readToken(request);
  const authenticated = Boolean(secret && current && current === secret);
  return NextResponse.json({ authenticated });
}

export async function POST(request: Request): Promise<NextResponse> {
  const secret = process.env.ADMIN_IMPORT_TOKEN || "";
  if (!secret) {
    return NextResponse.json({ error: "ADMIN_IMPORT_TOKEN is not configured." }, { status: 500 });
  }

  const body = (await request.json().catch(() => ({}))) as { token?: string };
  const token = String(body.token || "").trim();

  if (!token || token !== secret) {
    return NextResponse.json({ error: "Invalid admin token." }, { status: 401 });
  }

  const res = NextResponse.json({ authenticated: true });
  res.cookies.set(COOKIE_NAME, encodeURIComponent(token), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return res;
}

export async function DELETE(): Promise<NextResponse> {
  const res = NextResponse.json({ authenticated: false });
  res.cookies.set(COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}