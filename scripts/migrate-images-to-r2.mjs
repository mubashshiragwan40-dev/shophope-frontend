import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { S3Client, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

console.log('1. Script started...');

// Load .env.local automatically
const envPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  for (const line of envContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const k = trimmed.slice(0, eqIdx).trim();
      const v = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[k]) process.env[k] = v;
    }
  }
  console.log('2. .env.local loaded successfully');
}

const csvFile = process.argv[2];
if (!csvFile) {
  console.error('Usage: node scripts/migrate-images-to-r2.mjs <your-file.csv>');
  process.exit(1);
}

const {
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_PUBLIC_URL,
  R2_BUCKET_NAME = 'shophope-media',
} = process.env;

if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_PUBLIC_URL) {
  console.error('❌ Error: .env.local mein R2 keys (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_URL) missing hain!');
  process.exit(1);
}

const publicBaseUrl = R2_PUBLIC_URL.replace(/\/$/, '');

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
});

const urlCache = new Map();

async function uploadImageToR2(imageUrl) {
  const cleanUrl = imageUrl.trim();
  if (!cleanUrl || !cleanUrl.startsWith('http')) return cleanUrl;
  if (cleanUrl.startsWith(publicBaseUrl)) return cleanUrl;
  if (urlCache.has(cleanUrl)) return urlCache.get(cleanUrl);

  try {
    const parsed = new URL(cleanUrl);
    const baseName = path.basename(parsed.pathname, path.extname(parsed.pathname))
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-');
    const key = `products/${baseName || 'img'}-${Buffer.from(cleanUrl).toString('base64url').slice(0, 8)}.webp`;
    const finalUrl = `${publicBaseUrl}/${key}`;

    try {
      await s3.send(new HeadObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }));
      console.log(`⏭️  Already on R2: ${key}`);
      urlCache.set(cleanUrl, finalUrl);
      return finalUrl;
    } catch {}

    process.stdout.write(`⬇️  Downloading: ${baseName}... `);
    const res = await fetch(cleanUrl, {
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());

    const webpBuffer = await sharp(buffer)
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();

    await s3.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
        Body: webpBuffer,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );

    console.log(`✅ Uploaded!`);
    urlCache.set(cleanUrl, finalUrl);
    return finalUrl;
  } catch (err) {
    console.log(`⚠️  Skipped (${err.message})`);
    return cleanUrl;
  }
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function toCSV(rows) {
  return rows
    .map((r) =>
      r
        .map((cell) => {
          const s = String(cell ?? '');
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(',')
    )
    .join('\n');
}

async function main() {
  const inputPath = path.resolve(process.cwd(), csvFile);
  if (!fs.existsSync(inputPath)) {
    console.error(`❌ File not found: ${inputPath}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCSV(raw);
  const headers = rows[0];
  const imgColIdx = headers.findIndex((h) => h.trim().toLowerCase() === 'images');

  if (imgColIdx === -1) {
    console.error('❌ Error: CSV mein "Images" column nahi mila!');
    process.exit(1);
  }

  console.log(`3. 🚀 Processing ${rows.length - 1} rows from ${csvFile}...\n`);

  for (let i = 1; i < rows.length; i++) {
    const cell = rows[i][imgColIdx];
    if (!cell) continue;
    const urls = cell.split(',').map((u) => u.trim()).filter(Boolean);
    const updatedUrls = [];
    for (const u of urls) {
      updatedUrls.push(await uploadImageToR2(u));
    }
    rows[i][imgColIdx] = updatedUrls.join(', ');
  }

  const outName = `r2_${path.basename(csvFile)}`;
  const outPath = path.resolve(process.cwd(), outName);
  fs.writeFileSync(outPath, '\uFEFF' + toCSV(rows), 'utf8');
  console.log(`\n🎉 Done! Nayi file ban gayi: ${outName}`);
}

main();
