// app/api/admin/auth/route.ts
import { NextResponse } from "next/server";

const COOKIE_NAME = "shophope_admin_session";

function getExpectedCredentials(): { email: string; password: string } {
  const email = (process.env.ADMIN_EMAIL || "mubashshiragwan40@gmail.com").trim().toLowerCase();
  const password = (process.env.ADMIN_PASSWORD || process.env.ADMIN_IMPORT_TOKEN || "").trim();
  return { email, password };
}

function readCookieToken(request: Request): string {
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
  const { email, password } = getExpectedCredentials();
  const current = readCookieToken(request);
  const authenticated = Boolean(password && current && current === password);
  return NextResponse.json({
    authenticated,
    adminEmail: authenticated ? email : undefined,
  });
}

export async function POST(request: Request): Promise<NextResponse> {
  const { email: expectedEmail, password: expectedPassword } = getExpectedCredentials();
  if (!expectedPassword) {
    return NextResponse.json(
      { error: "ADMIN_PASSWORD or ADMIN_IMPORT_TOKEN is not configured on server." },
      { status: 500 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    identifier?: string;
    email?: string;
    password?: string;
    token?: string;
  };

  const identifier = String(body.identifier ?? body.email ?? "").trim().toLowerCase();
  const secretInput = String(body.password ?? body.token ?? "").trim();

  const validIdentifier =
    !identifier ||
    identifier === expectedEmail ||
    identifier === expectedEmail.split("@")[0];

  if (!secretInput || secretInput !== expectedPassword || !validIdentifier) {
    return NextResponse.json(
      { error: "Invalid email/username or password." },
      { status: 401 }
    );
  }

  const res = NextResponse.json({ authenticated: true, adminEmail: expectedEmail });
  res.cookies.set(COOKIE_NAME, encodeURIComponent(secretInput), {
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