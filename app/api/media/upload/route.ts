// app/api/media/upload/route.ts
import { NextResponse } from "next/server";
import { uploadBufferAsWebpToR2 } from "@/lib/r2-media";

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

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const folder = String(formData.get("folder") || "products");

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Image file is required." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const uploaded = await uploadBufferAsWebpToR2(
      Buffer.from(arrayBuffer),
      folder,
      file.name
    );

    return NextResponse.json({
      success: true,
      url: uploaded.url,
      key: uploaded.key,
      sizeKb: Math.round(uploaded.bytes / 1024),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Image upload failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}