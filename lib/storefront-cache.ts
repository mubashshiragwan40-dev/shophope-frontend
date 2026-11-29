// lib/storefront-cache.ts
export interface GraphQLErrorItem {
  message: string;
}

export interface GraphQLPayload<T> {
  data?: T;
  errors?: GraphQLErrorItem[];
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const MEMORY_CACHE = new Map<string, CacheEntry<unknown>>();
const DEFAULT_TTL_MS = 3 * 60 * 1000; // 3 minutes
const STORAGE_PREFIX = "shophope-gql-cache:";

function isClientBrowser(): boolean {
  return typeof window !== "undefined";
}

function readStorageCache<T>(storageKey: string, nowMs: number): T | null {
  if (!isClientBrowser()) return null;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.expiresAt !== "number") return null;
    if (nowMs > parsed.expiresAt) {
      window.sessionStorage.removeItem(storageKey);
      return null;
    }
    return parsed.value;
  } catch {
    return null;
  }
}

function writeStorageCache<T>(storageKey: string, value: T, ttlMs: number): void {
  if (!isClientBrowser()) return;
  try {
    const entry: CacheEntry<T> = {
      value,
      expiresAt: Date.now() + ttlMs,
    };
    window.sessionStorage.setItem(storageKey, JSON.stringify(entry));
  } catch {
    // Ignore sessionStorage quota or private mode errors
  }
}

export function getCachedGraphQL<T>(cacheKey: string): T | null {
  if (!isClientBrowser()) return null;
  const nowMs = Date.now();
  const mem = MEMORY_CACHE.get(cacheKey) as CacheEntry<T> | undefined;
  if (mem) {
    if (nowMs <= mem.expiresAt) return mem.value;
    MEMORY_CACHE.delete(cacheKey);
  }
  const stored = readStorageCache<T>(`${STORAGE_PREFIX}${cacheKey}`, nowMs);
  if (stored !== null) {
    MEMORY_CACHE.set(cacheKey, { value: stored, expiresAt: nowMs + DEFAULT_TTL_MS });
    return stored;
  }
  return null;
}

export function setCachedGraphQL<T>(
  cacheKey: string,
  value: T,
  ttlMs: number = DEFAULT_TTL_MS
): void {
  if (!isClientBrowser()) return;
  MEMORY_CACHE.set(cacheKey, { value, expiresAt: Date.now() + ttlMs });
  writeStorageCache(`${STORAGE_PREFIX}${cacheKey}`, value, ttlMs);
}

export async function fetchGraphQLCached<TData>({
  apiUrl,
  query,
  variables,
  cacheKey,
  ttlMs = DEFAULT_TTL_MS,
  signal,
  forceRefresh = false,
}: {
  apiUrl: string;
  query: string;
  variables?: Record<string, unknown>;
  cacheKey: string;
  ttlMs?: number;
  signal?: AbortSignal;
  forceRefresh?: boolean;
}): Promise<TData> {
  if (isClientBrowser() && !forceRefresh) {
    const cached = getCachedGraphQL<TData>(cacheKey);
    if (cached !== null) return cached;
  }

  const res = await fetch(apiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal,
  });

  if (!res.ok) {
    throw new Error(`GraphQL request failed with status ${res.status}`);
  }

  const json = (await res.json()) as GraphQLPayload<TData>;
  if (json.errors && json.errors.length > 0) {
    throw new Error(json.errors[0].message);
  }

  if (!json.data) {
    throw new Error("Empty GraphQL response.");
  }

  if (isClientBrowser()) {
    setCachedGraphQL(cacheKey, json.data, ttlMs);
  }
  return json.data;
}

export function preloadImageBatch(urls: Array<string | null | undefined>, limit: number = 12): void {
  if (!isClientBrowser()) return;
  const seen = new Set<string>();
  let count = 0;

  for (const raw of urls) {
    if (count >= limit) break;
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    count += 1;

    const img = new Image();
    img.decoding = "async";
    img.src = clean;
  }
}