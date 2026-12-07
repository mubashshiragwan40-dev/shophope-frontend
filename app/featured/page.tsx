// app/featured/page.tsx
"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { WISHLIST_EVENT, readWishlist, toggleWishlist } from "@/lib/wishlist";
import { addToCart, formatKD, type CartItem } from "@/lib/cart";
import { EXPRESS_BUY_NOW_KEY } from "@/app/product/[slug]/product-client";
import {
  STOREFRONT_GRAPHQL_ENDPOINT,
  fetchGraphQLCached,
  getCachedGraphQL,
  preloadImageBatch,
} from "@/lib/storefront-cache";
import ProtectedProductImage from "@/components/protected-product-image";
import QuickSelectModal, {
  type QuickSelectAction,
  type QuickSelectProduct,
  type QuickSelectVariation,
} from "@/components/quick-select-modal";

interface GraphQLCategory {
  databaseId: number;
  name: string;
  slug: string;
}

interface GraphQLProduct extends QuickSelectProduct {
  featured?: boolean | null;
  stockStatus?: string | null;
  productCategories: { nodes: GraphQLCategory[] } | null;
}

interface FeaturedQueryData {
  products?: {
    nodes: GraphQLProduct[];
  };
}

type SortKey = "default" | "price-asc" | "price-desc" | "name-asc";

const FEATURED_CACHE_KEY = "featured:products:v1";
const PAGE_SIZE = 12;

const FEATURED_PRODUCTS_QUERY = `
  query GetFeaturedCatalog {
    products(first: 100) {
      nodes {
        id
        databaseId
        name
        slug
        featured
        ... on InventoriedProduct {
          stockStatus
        }
        ... on SimpleProduct {
          price
          regularPrice
        }
        ... on VariableProduct {
          price
          regularPrice
          variations(first: 25) {
            nodes {
              id
              databaseId
              price
              ... on InventoriedProduct {
                stockStatus
              }
              ... on ProductVariation {
                purchasable
              }
              image {
                sourceUrl
              }
              attributes {
                nodes {
                  name
                  value
                }
              }
            }
          }
        }
        image {
          sourceUrl
        }
        productCategories {
          nodes {
            databaseId
            name
            slug
          }
        }
      }
    }
  }
`;

function htmlToText(html: string): string {
  if (typeof window === "undefined") return html.replace(/<[^>]*>/g, "");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.body.textContent ?? "";
}

function parseAmount(html: string | null | undefined): number | null {
  if (!html) return null;
  const match = htmlToText(html).match(/\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const value = parseFloat(match[0].replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

function getDiscountPercent(
  price: string | null | undefined,
  regularPrice: string | null | undefined
): number | null {
  const current = parseAmount(price);
  const regular = parseAmount(regularPrice);
  if (current === null || regular === null || regular <= current) return null;
  return Math.round(((regular - current) / regular) * 100);
}

function hasProductVariations(product: GraphQLProduct): boolean {
  return (product.variations?.nodes?.length ?? 0) > 0;
}

function formatCartVariationName(
  productName: string,
  variationName: string | undefined,
  attributes?: Array<{ name: string; value: string }>
): string {
  const cleanProduct = productName.trim();
  const attrLabel = (attributes ?? [])
    .map((a) => a.value.trim())
    .filter(Boolean)
    .map((v) => v.replace(/[-_]+/g, " "))
    .join(", ");

  if (attrLabel) return `${cleanProduct} — ${attrLabel}`;

  const rawVar = (variationName ?? "").trim();
  if (!rawVar) return cleanProduct;

  const escaped = cleanProduct.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = rawVar.replace(new RegExp(`^${escaped}\\s*[-–—|:]\\s*`, "i"), "").trim();
  if (!stripped || stripped.toLowerCase() === cleanProduct.toLowerCase()) return cleanProduct;
  return `${cleanProduct} — ${stripped}`;
}

function HeartIcon({ filled = false }: { filled?: boolean }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8Z" />
    </svg>
  );
}

export default function FeaturedPage(): ReactNode {
  const router = useRouter();
  const [allProducts, setAllProducts] = useState<GraphQLProduct[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState<number>(0);

  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [onSaleOnly, setOnSaleOnly] = useState<boolean>(false);
  const [sort, setSort] = useState<SortKey>("default");
  const [page, setPage] = useState<number>(1);

  const [wishlist, setWishlist] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [quickSelectProduct, setQuickSelectProduct] = useState<GraphQLProduct | null>(null);
  const [quickSelectAction, setQuickSelectAction] = useState<QuickSelectAction | null>(null);

  useEffect(() => {
    const sync = (): void => setWishlist(readWishlist().map((i) => i.id));
    sync();
    window.addEventListener(WISHLIST_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(WISHLIST_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const warm = reloadKey === 0 ? getCachedGraphQL<FeaturedQueryData>(FEATURED_CACHE_KEY) : null;
    if (warm?.products?.nodes) {
      setAllProducts(warm.products.nodes);
      setLoading(false);
    }
    const hasWarm = warm !== null;

    async function loadFeatured(): Promise<void> {
      try {
        if (!hasWarm) setLoading(true);
        setError(null);

        const data: FeaturedQueryData = await fetchGraphQLCached<FeaturedQueryData>({
          apiUrl: STOREFRONT_GRAPHQL_ENDPOINT,
          query: FEATURED_PRODUCTS_QUERY,
          cacheKey: FEATURED_CACHE_KEY,
          signal: controller.signal,
          forceRefresh: reloadKey > 0,
        });

        if (!controller.signal.aborted) {
          const nodes = data.products?.nodes ?? [];
          setAllProducts(nodes);
          preloadImageBatch(
            nodes.map((p) => p.image?.sourceUrl),
            PAGE_SIZE
          );
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!controller.signal.aborted && !hasWarm) {
          setError(err instanceof Error ? err.message : "Unable to load featured products.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    loadFeatured();
    return () => controller.abort();
  }, [reloadKey]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const featuredBaseList: GraphQLProduct[] = useMemo(() => {
    const starred = allProducts.filter((p) => Boolean(p.featured));
    return starred.length > 0 ? starred : allProducts;
  }, [allProducts]);

  const categoryTabs: string[] = useMemo(() => {
    const names = new Set<string>();
    for (const p of featuredBaseList) {
      for (const c of p.productCategories?.nodes ?? []) {
        if (c.name && c.name.toLowerCase() !== "uncategorized") {
          names.add(c.name);
        }
      }
    }
    return ["ALL", ...Array.from(names).sort((a, b) => a.localeCompare(b))];
  }, [featuredBaseList]);

  const filteredList: GraphQLProduct[] = useMemo(() => {
    let list = featuredBaseList.filter((p) => {
      if (
        selectedCategory !== "ALL" &&
        !(p.productCategories?.nodes ?? []).some(
          (c) => c.name.toLowerCase() === selectedCategory.toLowerCase()
        )
      ) {
        return false;
      }
      if (onSaleOnly && getDiscountPercent(p.price, p.regularPrice) === null) {
        return false;
      }
      return true;
    });

    if (sort === "price-asc") {
      list = [...list].sort((a, b) => (parseAmount(a.price) ?? 0) - (parseAmount(b.price) ?? 0));
    } else if (sort === "price-desc") {
      list = [...list].sort((a, b) => (parseAmount(b.price) ?? 0) - (parseAmount(a.price) ?? 0));
    } else if (sort === "name-asc") {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    }

    return list;
  }, [featuredBaseList, selectedCategory, onSaleOnly, sort]);

  const pageCount = Math.max(1, Math.ceil(filteredList.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageItems = filteredList.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const executeAddWithId = (
    slug: string,
    itemId: string,
    itemName: string,
    image: string | null,
    unitPrice: number
  ): void => {
    addToCart({ id: itemId, slug, name: itemName, image, price: unitPrice });
    setToast(`Added: ${itemName}`);
  };

  const executeBuyNowWithId = (
    slug: string,
    itemId: string,
    itemName: string,
    image: string | null,
    unitPrice: number
  ): void => {
    const expressItem: CartItem = {
      id: itemId,
      slug,
      name: itemName,
      image,
      price: unitPrice,
      quantity: 1,
    };
    try {
      sessionStorage.setItem(EXPRESS_BUY_NOW_KEY, JSON.stringify(expressItem));
    } catch {
      addToCart({
        id: expressItem.id,
        slug: expressItem.slug,
        name: expressItem.name,
        image: expressItem.image,
        price: expressItem.price,
      });
    }
    router.push("/checkout?mode=buy_now");
  };

  const handleAddToCart = (product: GraphQLProduct): void => {
    if (hasProductVariations(product)) {
      setQuickSelectProduct(product);
      setQuickSelectAction("cart");
      return;
    }
    executeAddWithId(
      product.slug,
      String(product.databaseId),
      product.name,
      product.image?.sourceUrl ?? null,
      parseAmount(product.price) ?? 0
    );
  };

  const handleBuyNow = (product: GraphQLProduct): void => {
    if (hasProductVariations(product)) {
      setQuickSelectProduct(product);
      setQuickSelectAction("buy_now");
      return;
    }
    const price = parseAmount(product.price);
    if (price === null) return;
    executeBuyNowWithId(
      product.slug,
      String(product.databaseId),
      product.name,
      product.image?.sourceUrl ?? null,
      price
    );
  };

  const handleQuickSelectConfirm = ({
    product,
    variation,
    unitPrice,
    action,
  }: {
    product: QuickSelectProduct;
    variation: QuickSelectVariation;
    unitPrice: number;
    action: QuickSelectAction;
  }): void => {
    const variationIdStr = String(variation.databaseId);
    const fullName = formatCartVariationName(
      product.name,
      variation.name,
      variation.attributes?.nodes
    );
    const imgUrl = variation.image?.sourceUrl || product.image?.sourceUrl || null;

    setQuickSelectProduct(null);
    setQuickSelectAction(null);

    if (action === "buy_now") {
      executeBuyNowWithId(product.slug, variationIdStr, fullName, imgUrl, unitPrice);
    } else {
      executeAddWithId(product.slug, variationIdStr, fullName, imgUrl, unitPrice);
    }
  };

  const handleToggleWishlist = (product: GraphQLProduct): void => {
    const added = toggleWishlist({
      id: product.id,
      slug: product.slug,
      name: product.name,
      image: product.image?.sourceUrl ?? null,
      price: parseAmount(product.price) ?? 0,
    });
    setToast(added ? "Added to wishlist" : "Removed from wishlist");
  };

  return (
    <div className="w-full overflow-x-hidden">
      <section className="bg-[#f8f9fa] border-b border-[#e9ecef]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9">
          <nav aria-label="Breadcrumb" className="text-xs text-[#6c757d] mb-1.5">
            <Link href="/" className="hover:text-[#e91e63] transition-colors">
              Home
            </Link>
            <span className="mx-2">/</span>
            <span className="text-[#212529] font-medium">Featured Products</span>
          </nav>
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#e91e63]">
                Curated Selection · Kuwait
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-[#212529]">
                Featured Products
              </h1>
            </div>
            <Link
              href="/shop"
              className="inline-flex h-9 px-4 items-center justify-center rounded-lg border border-[#dee2e6] bg-white hover:border-[#e91e63] text-xs font-semibold uppercase tracking-wide text-[#212529] hover:text-[#e91e63] transition-colors w-fit"
            >
              Browse full catalog
            </Link>
          </div>
        </div>
      </section>

      <section className="bg-white py-6 sm:py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {!loading && !error && categoryTabs.length > 1 && (
            <div className="mb-5 flex items-center gap-2 overflow-x-auto pb-1">
              {categoryTabs.map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setSelectedCategory(cat);
                      setPage(1);
                    }}
                    className={`h-9 shrink-0 px-4 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? "bg-[#212529] text-white"
                        : "bg-[#f8f9fa] text-[#212529] border border-[#dee2e6] hover:border-[#e91e63] hover:text-[#e91e63]"
                    }`}
                  >
                    {cat === "ALL" ? "All Featured" : cat}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-6 border-b border-[#e9ecef]">
            <div className="flex items-center gap-4">
              <p className="text-xs sm:text-sm text-[#6c757d]">
                {loading
                  ? "Loading featured selection..."
                  : `Showing ${pageItems.length} of ${filteredList.length} featured products`}
              </p>
              <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-[#495057] cursor-pointer">
                <input
                  type="checkbox"
                  checked={onSaleOnly}
                  onChange={(e) => {
                    setOnSaleOnly(e.target.checked);
                    setPage(1);
                  }}
                  className="w-4 h-4 rounded accent-[#e91e63]"
                />
                <span>On sale only</span>
              </label>
            </div>

            <select
              aria-label="Sort featured products"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as SortKey);
                setPage(1);
              }}
              className="h-9 sm:h-10 px-3 border border-[#dee2e6] rounded-lg text-xs sm:text-sm bg-white text-[#212529] focus:outline-none focus:border-[#e91e63]"
            >
              <option value="default">Default sorting</option>
              <option value="name-asc">Name: A to Z</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
            </select>
          </div>

          {loading && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5" aria-busy="true">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="h-85 sm:h-100 rounded-xl bg-[#f8f9fa] border border-[#e9ecef] animate-pulse"
                />
              ))}
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="max-w-xl mx-auto text-center border border-[#e9ecef] p-6 sm:p-8 bg-[#f8f9fa] rounded-xl"
            >
              <p className="font-bold text-[#212529]">We couldn&apos;t load featured products.</p>
              <p className="mt-1 text-sm text-[#6c757d]">{error}</p>
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="mt-5 bg-[#e91e63] hover:bg-[#c2185b] text-white text-xs font-semibold uppercase tracking-wider px-6 py-3 rounded-lg transition-colors"
              >
                Retry
              </button>
            </div>
          )}

          {!loading && !error && pageItems.length === 0 && (
            <div className="text-center py-12 px-4 bg-[#f8f9fa] border border-[#e9ecef] rounded-xl">
              <p className="text-sm text-[#495057] font-medium">
                No featured products match your current filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory("ALL");
                  setOnSaleOnly(false);
                  setPage(1);
                }}
                className="mt-4 h-10 px-5 bg-[#e91e63] hover:bg-[#c2185b] text-white text-xs font-semibold uppercase tracking-wide rounded-lg transition-colors"
              >
                Reset filters
              </button>
            </div>
          )}

          {!loading && !error && pageItems.length > 0 && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
              {pageItems.map((product) => {
                const categoryName =
                  product.productCategories?.nodes?.map((n) => n.name).join(" · ") || "Featured";
                const discount = getDiscountPercent(product.price, product.regularPrice);
                const priceNum = parseAmount(product.price);
                const regularNum = parseAmount(product.regularPrice);
                const isOutOfStock = product.stockStatus === "OUT_OF_STOCK";
                const productHref = `/product/${product.slug}`;
                const isWishlisted = wishlist.includes(product.id);

                return (
                  <article
                    key={product.id}
                    className="group relative flex flex-col h-full bg-white rounded-xl border border-[#e9ecef] overflow-hidden shadow-[0_1px_4px_rgba(33,37,41,0.04)] hover:border-[#dee2e6] hover:shadow-[0_10px_24px_rgba(33,37,41,0.08)] lg:hover:-translate-y-0.5 transition-all duration-200"
                  >
                    <div className="absolute top-2.5 left-2.5 z-10 flex flex-wrap gap-1">
                      {discount !== null && (
                        <span className="bg-[#e91e63] text-white text-[10.5px] sm:text-[11px] font-bold px-2 py-0.5 rounded-md">
                          {`-${discount}%`}
                        </span>
                      )}
                      <span className="bg-[#212529] text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md">
                        Featured
                      </span>
                    </div>

                    <div className="relative p-2 sm:p-3 pb-0">
                      <Link
                        href={productHref}
                        aria-label={product.name}
                        className="block w-full aspect-square rounded-lg overflow-hidden bg-[#f8f9fa]"
                      >
                        <ProtectedProductImage
                          src={product.image?.sourceUrl}
                          alt={product.name}
                          imgClassName="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      </Link>

                      <button
                        type="button"
                        onClick={() => handleToggleWishlist(product)}
                        aria-pressed={isWishlisted}
                        aria-label={isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
                        className={`absolute top-3.5 right-3.5 sm:top-4 sm:right-4 z-10 w-8 h-8 inline-flex items-center justify-center rounded-full border shadow-sm transition-colors ${
                          isWishlisted
                            ? "bg-[#e91e63] text-white border-[#e91e63]"
                            : "bg-white/95 text-[#212529] border-[#e9ecef] hover:text-[#e91e63]"
                        }`}
                      >
                        <HeartIcon filled={isWishlisted} />
                      </button>
                    </div>

                    <div className="flex flex-col flex-1 p-3 sm:p-4 gap-1">
                      <p className="text-[11px] font-medium text-[#6c757d] truncate" title={categoryName}>
                        {categoryName}
                      </p>
                      <Link
                        href={productHref}
                        title={product.name}
                        className="line-clamp-2 min-h-9 sm:min-h-10 text-[13px] sm:text-[15px] font-semibold leading-snug text-[#212529] hover:text-[#e91e63] transition-colors"
                      >
                        {product.name}
                      </Link>

                      {product.stockStatus && (
                        <p
                          className={`text-[11px] font-medium ${
                            isOutOfStock ? "text-[#dc3545]" : "text-[#198754]"
                          }`}
                        >
                          {isOutOfStock ? "Out of stock" : "In stock"}
                        </p>
                      )}

                      <div className="mt-auto pt-2.5 flex flex-col gap-2">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          {priceNum !== null ? (
                            <span className="text-[14px] sm:text-[16px] font-bold text-[#212529]">
                              {formatKD(priceNum)}
                            </span>
                          ) : (
                            <span className="text-xs font-semibold text-[#6c757d]">Select options</span>
                          )}
                          {discount !== null && regularNum !== null && (
                            <span className="text-[11.5px] sm:text-[12.5px] text-[#6c757d] line-through">
                              {formatKD(regularNum)}
                            </span>
                          )}
                        </div>

                        {isOutOfStock || priceNum === null ? (
                          <Link
                            href={productHref}
                            className="h-8 sm:h-10 w-full inline-flex items-center justify-center rounded-lg bg-[#212529] hover:bg-[#343a40] text-white text-[10.5px] sm:text-xs font-semibold uppercase tracking-wide transition-colors whitespace-nowrap"
                          >
                            View product
                          </Link>
                        ) : (
                          <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
                            <button
                              type="button"
                              onClick={() => handleAddToCart(product)}
                              className="h-8 sm:h-10 px-1.5 border border-[#212529] bg-white hover:bg-[#f8f9fa] active:scale-[0.98] text-[#212529] text-[10.5px] sm:text-xs font-semibold uppercase rounded-lg transition-all whitespace-nowrap"
                            >
                              Add cart
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBuyNow(product)}
                              className="h-8 sm:h-10 px-1.5 bg-[#e91e63] hover:bg-[#c2185b] active:scale-[0.98] text-white text-[10.5px] sm:text-xs font-semibold uppercase rounded-lg transition-all whitespace-nowrap"
                            >
                              Buy now
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {pageCount > 1 && (
            <nav aria-label="Pagination" className="mt-8 flex justify-center items-center gap-2 flex-wrap">
              {Array.from({ length: pageCount }).map((_, i) => {
                const n = i + 1;
                const active = n === currentPage;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      setPage(n);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    aria-current={active ? "page" : undefined}
                    className={`w-9 h-9 sm:w-10 sm:h-10 text-xs sm:text-sm font-semibold rounded-lg border transition-colors ${
                      active
                        ? "bg-[#e91e63] border-[#e91e63] text-white"
                        : "bg-white border-[#dee2e6] text-[#212529] hover:border-[#e91e63] hover:text-[#e91e63]"
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </nav>
          )}
        </div>
      </section>

      <QuickSelectModal
        product={quickSelectProduct}
        action={quickSelectAction}
        onClose={() => {
          setQuickSelectProduct(null);
          setQuickSelectAction(null);
        }}
        onConfirm={handleQuickSelectConfirm}
      />

      <div
        aria-live="polite"
        className={`fixed bottom-20 md:bottom-6 left-4 sm:left-auto sm:right-6 z-60 max-w-70 bg-[#212529] text-white text-sm font-medium px-4 py-3 rounded-lg shadow-xl flex items-center gap-2.5 transition-all duration-300 ${
          toast ? "translate-y-0 opacity-100" : "translate-y-5 opacity-0 pointer-events-none"
        }`}
      >
        <span className="w-2 h-2 rounded-full bg-[#e91e63] shrink-0" />
        <span className="line-clamp-1">{toast ?? ""}</span>
      </div>
    </div>
  );
}