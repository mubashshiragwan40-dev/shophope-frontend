// app/api/media/upload/route.ts
import { randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { uploadBufferAsWebpToR2 } from "@/lib/r2-media";

const COOKIE_NAME = "shophope_admin_session";
const MAX_DOC_BYTES = 15 * 1024 * 1024; // 15 MB

const DOCUMENT_MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv; charset=utf-8",
};

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isAuthorized(request: Request): boolean {
  const secret = process.env.ADMIN_IMPORT_TOKEN?.trim();
  if (!secret) return false;

  const authHeader = (request.headers.get("authorization") || "").trim();
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const tokenHeader = (request.headers.get("x-admin-token") || "").trim();
  if (bearer && safeEqual(bearer, secret)) return true;
  if (tokenHeader && safeEqual(tokenHeader, secret)) return true;

  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1 && part.slice(0, idx).trim() === COOKIE_NAME) {
      const val = decodeURIComponent(part.slice(idx + 1).trim());
      if (safeEqual(val, secret)) return true;
    }
  }
  return false;
}

function getR2Client(): {
  client: S3Client;
  bucket: string;
  publicBaseUrl: string;
} {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket =
    process.env.R2_BUCKET_NAME?.trim() ||
    process.env.R2_BUCKET?.trim() ||
    "shophope-media";
  const publicBaseUrl = (process.env.R2_PUBLIC_URL?.trim() || "").replace(
    /\/+$/,
    ""
  );

  if (!accountId || !accessKeyId || !secretAccessKey || !publicBaseUrl) {
    throw new Error("Missing Cloudflare R2 environment variables.");
  }

  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });

  return { client, bucket, publicBaseUrl };
}

function sanitizeFileBase(filename: string): string {
  const base = filename.replace(/^.*[\\/]/, "").replace(/\.[^/.]+$/, "");
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "document"
  );
}

function resolveDocumentMeta(file: File): {
  ext: string;
  contentType: string;
} | null {
  const name = String(file.name || "").toLowerCase();
  const mime = String(file.type || "").toLowerCase();

  for (const [ext, contentType] of Object.entries(DOCUMENT_MIME_BY_EXT)) {
    if (name.endsWith(ext)) {
      return { ext, contentType };
    }
  }

  if (mime === "application/pdf") {
    return { ext: ".pdf", contentType: "application/pdf" };
  }
  if (mime === "text/csv") {
    return { ext: ".csv", contentType: "text/csv; charset=utf-8" };
  }

  return null;
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const rawFolder = String(formData.get("folder") || "products");
    const folder =
      rawFolder.replace(/[^a-zA-Z0-9-_]/g, "").slice(0, 40) || "products";

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "File is required." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (buffer.byteLength === 0) {
      return NextResponse.json({ error: "File is empty." }, { status: 400 });
    }

    const docMeta = resolveDocumentMeta(file);
    if (docMeta) {
      if (buffer.byteLength > MAX_DOC_BYTES) {
        return NextResponse.json(
          { error: "Document exceeds 15 MB limit." },
          { status: 400 }
        );
      }

      const { client, bucket, publicBaseUrl } = getR2Client();
      const safeName = sanitizeFileBase(file.name);
      const token = randomBytes(6).toString("hex");
      const key = `${folder}/${Date.now()}-${safeName}-${token}${docMeta.ext}`;

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: docMeta.contentType,
          ContentDisposition: `inline; filename="${safeName}${docMeta.ext}"`,
          CacheControl: "public, max-age=31536000, immutable",
        })
      );

      const url = `${publicBaseUrl}/${key}`;
      return NextResponse.json({
        success: true,
        url,
        key,
        sizeKb: Math.max(1, Math.round(buffer.byteLength / 1024)),
      });
    }

    const uploaded = await uploadBufferAsWebpToR2(buffer, folder, file.name);

    return NextResponse.json({
      success: true,
      url: uploaded.url,
      key: uploaded.key,
      sizeKb: Math.round(uploaded.bytes / 1024),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Upload failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}