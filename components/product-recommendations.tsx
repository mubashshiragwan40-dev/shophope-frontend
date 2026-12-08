// components/product-recommendations.tsx
"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { addToCart, formatKD } from "@/lib/cart";
import { cleanPlainText } from "@/lib/order-email";

interface RecommendedProduct {
  id: number;
  slug: string | null;
  sku: string | null;
  name: string;
  effective_price: number | string | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  primary_image: string | null;
  in_stock: boolean | null;
}

interface RecommendationsApiResponse {
  upsells?: RecommendedProduct[];
  crossSells?: RecommendedProduct[];
  items?: RecommendedProduct[];
}

function getItemPrice(item: RecommendedProduct): number {
  const raw = item.effective_price ?? item.sale_price ?? item.regular_price ?? 0;
  const n = typeof raw === "number" ? raw : parseFloat(String(raw));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export default function ProductRecommendations({
  productId,
  variant = "upsell",
  title,
}: {
  productId?: number;
  variant?: "upsell" | "cross_sell";
  title?: string;
}): ReactNode {
  const [items, setItems] = useState<RecommendedProduct[]>([]);
  const [addedIds, setAddedIds] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let active = true;
    const query = productId ? `?productId=${productId}` : "";
    fetch(`/api/recommendations${query}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((rawData: unknown) => {
        if (!active || !rawData || typeof rawData !== "object") return;
        const data = rawData as RecommendationsApiResponse;
        const chosen =
          variant === "cross_sell"
            ? data.crossSells?.length
              ? data.crossSells
              : data.items
            : data.upsells?.length
              ? data.upsells
              : data.items;
        setItems((chosen || []).slice(0, 4));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [productId, variant]);

  if (items.length === 0) return null;

  const heading =
    title ||
    (variant === "cross_sell" ? "Complete the Look" : "Frequently Bought Together");

  const handleQuickAdd = (item: RecommendedProduct): void => {
    const price = getItemPrice(item);
    addToCart({
      id: String(item.id),
      slug: item.slug || String(item.id),
      name: cleanPlainText(item.name),
      price,
      image: item.primary_image ?? null,
    });
    setAddedIds((prev) => ({ ...prev, [item.id]: true }));
    window.setTimeout(() => {
      setAddedIds((prev) => ({ ...prev, [item.id]: false }));
    }, 1500);
  };

  return (
    <section className="mt-10 bg-white border border-[#e9ecef] rounded-2xl p-5 sm:p-6">
      <h2 className="text-lg font-bold text-[#212529] mb-4">{heading}</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {items.map((item) => {
          const price = getItemPrice(item);
          const isAdded = Boolean(addedIds[item.id]);
          const href = item.slug ? `/product/${item.slug}` : "/shop";

          return (
            <div
              key={item.id}
              className="border border-[#e9ecef] rounded-xl p-3 flex flex-col justify-between gap-2.5"
            >
              <div>
                <Link
                  href={href}
                  className="block aspect-square rounded-lg overflow-hidden bg-[#f8f9fa] mb-2"
                >
                  {item.primary_image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.primary_image}
                      alt={cleanPlainText(item.name)}
                      className="w-full h-full object-cover"
                    />
                  ) : null}
                </Link>
                <Link
                  href={href}
                  className="text-xs sm:text-sm font-semibold text-[#212529] hover:text-[#e91e63] line-clamp-2"
                >
                  {cleanPlainText(item.name)}
                </Link>
                <p className="mt-1 text-xs sm:text-sm font-extrabold text-[#e91e63]">
                  {formatKD(price)}
                </p>
              </div>

              <button
                type="button"
                disabled={item.in_stock === false}
                onClick={() => handleQuickAdd(item)}
                className="w-full h-9 rounded-lg bg-[#212529] hover:bg-[#e91e63] disabled:opacity-40 text-white text-xs font-bold uppercase transition-colors"
              >
                {item.in_stock === false
                  ? "Out of Stock"
                  : isAdded
                    ? "Added ✓"
                    : "Add to Cart"}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}