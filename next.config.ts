// next.config.ts
import type { NextConfig } from "next";

const supabaseOrigin = (() => {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
})();

const r2Origin = (() => {
  const raw = process.env.R2_PUBLIC_URL?.trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
})();

const connectSources = [
  "'self'",
  "https://*.supabase.co",
  "wss://*.supabase.co",
  supabaseOrigin,
  r2Origin,
  "https://www.google-analytics.com",
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://www.facebook.com",
  "https://web.facebook.com",
  "https://connect.facebook.net",
  "https://*.a.run.app",
  "https://*.on.aws",
  "https://accounts.google.com",
  "https://www.googleapis.com",
  "https://*.shophope.online",
  "http://localhost",
].filter(Boolean);

const cspHeader = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://connect.facebook.net https://pagead2.googlesyndication.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' https://fonts.gstatic.com",
  `connect-src ${connectSources.join(" ")}`,
  "frame-src 'self' https://accounts.google.com https://www.facebook.com https://web.facebook.com https://staticxx.facebook.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://www.facebook.com https://web.facebook.com",
  "frame-ancestors 'self'",
].join("; ");

const remotePatterns: NonNullable<NextConfig["images"]>["remotePatterns"] = [
  {
    protocol: "https",
    hostname: "www.shophope.online",
  },
  {
    protocol: "https",
    hostname: "shophope.online",
  },
  {
    protocol: "https",
    hostname: "**.shophope.online",
  },
  {
    protocol: "https",
    hostname: "**.supabase.co",
  },
  {
    protocol: "https",
    hostname: "**.r2.dev",
  },
];

if (r2Origin) {
  try {
    const r2Host = new URL(r2Origin).hostname;
    if (r2Host && !remotePatterns.some((p) => p.hostname === r2Host)) {
      remotePatterns.push({ protocol: "https", hostname: r2Host });
    }
  } catch {
    // ignore invalid R2_PUBLIC_URL
  }
}

const nextConfig: NextConfig = {
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: cspHeader },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;