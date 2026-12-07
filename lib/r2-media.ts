// lib/r2-media.ts
import "server-only";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { createHash } from "node:crypto";

interface R2Config {
  client: S3Client;
  bucket: string;
  publicUrl: string;
}

let cachedR2: R2Config | null = null;

function getR2Config(): R2Config {
  if (cachedR2) return cachedR2;

  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME || "shophope-media";
  const publicUrl = (process.env.R2_PUBLIC_URL || "").replace(/\/+$/, "");

  if (!accountId || !accessKeyId || !secretAccessKey || !publicUrl) {
    throw new Error(
      "Missing Cloudflare R2 config (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_URL)."
    );
  }

  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });

  cachedR2 = { client, bucket, publicUrl };
  return cachedR2;
}

async function objectExists(client: S3Client, bucket: string, key: string): Promise<boolean> {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Converts an image buffer to fast WebP (max 1400x1400, quality 82) and uploads to Cloudflare R2.
 * Returns the public CDN URL.
 */
export async function uploadBufferAsWebpToR2(
  inputBuffer: Buffer,
  folder: string = "products",
  customSlug?: string
): Promise<{ url: string; key: string; bytes: number }> {
  const { client, bucket, publicUrl } = getR2Config();

  const webpBuffer = await sharp(inputBuffer)
    .rotate()
    .resize({
      width: 1400,
      height: 1400,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 82, effort: 4 })
    .toBuffer();

  const hash = createHash("sha256").update(webpBuffer).digest("hex").slice(0, 16);
  const safeSlug = (customSlug || "item")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

  const cleanFolder = folder.replace(/^\/+|\/+$/g, "");
  const key = `${cleanFolder}/${safeSlug}-${hash}.webp`;

  const exists = await objectExists(client, bucket, key);
  if (!exists) {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: webpBuffer,
        ContentType: "image/webp",
        CacheControl: "public, max-age=31536000, immutable",
      })
    );
  }

  return {
    url: `${publicUrl}/${key}`,
    key,
    bytes: webpBuffer.byteLength,
  };
}

export async function mirrorRemoteImageToR2(
  sourceUrl: string,
  folder: string = "migrated"
): Promise<string> {
  const trimmed = sourceUrl.trim();
  if (!trimmed) return "";

  const { publicUrl } = getR2Config();
  if (trimmed.startsWith(publicUrl)) {
    return trimmed;
  }

  const res = await fetch(trimmed, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch remote image (${res.status}): ${trimmed}`);
  }

  const arrayBuf = await res.arrayBuffer();
  const baseName = trimmed.split("/").pop()?.split("?")[0] || "product";
  const uploaded = await uploadBufferAsWebpToR2(
    Buffer.from(arrayBuf),
    folder,
    baseName
  );
  return uploaded.url;
}