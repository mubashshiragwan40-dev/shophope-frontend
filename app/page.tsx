// app/page.tsx
"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addToCart, formatKD, type CartItem } from "@/lib/cart";
import { WISHLIST_EVENT, readWishlist, toggleWishlist } from "@/lib/wishlist";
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

/* ============================================================
   TYPES
   ============================================================ */
interface GraphQLCategory {
  id?: string;
  databaseId?: number;
  name: string;
  slug?: string;
  parentDatabaseId?: number | null;
}

interface GraphQLProduct extends QuickSelectProduct {
  featured?: boolean | null;
  stockStatus?: string | null;
  productCategories: { nodes: GraphQLCategory[] } | null;
}

interface HomeProductsData {
  products?: {
    nodes: GraphQLProduct[];
  };
}

interface HeroSlide {
  id: number;
  desktopSrc: string;
  mobileSrc: string;
  alt: string;
  width: number;
  height: number;
}

interface HotCard {
  id: number;
  eyebrow: string;
  title: string[];
  path: string;
  src: string;
  bg: string;
}

interface PromoTile {
  id: number;
  title: string;
  path: string;
  src: string;
  width: number;
  height: number;
}

interface VideoTile {
  id: number;
  title: string;
  path: string;
  src: string;
}

interface CategorySummary {
  name: string;
  slug: string;
  count: number;
  startingPrice: number | null;
  sampleImage: string | null;
}

/* ============================================================
   CONSTANTS
   ============================================================ */
const API_URL: string = STOREFRONT_GRAPHQL_ENDPOINT;

const HOME_CACHE_KEY: string = "home:products:v3:60";

const PRODUCTS_QUERY: string = `
  query GetHomeProducts {
    products(first: 60) {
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
            id
            databaseId
            name
            slug
            parentDatabaseId
          }
        }
      }
    }
  }
`;

const HERO_SLIDES: HeroSlide[] = [
  {
    id: 1,
    desktopSrc: "/banner-shop-hope-1.jpg",
    mobileSrc: "/banner-shop-hope-1.jpg",
    alt: "Essential Comfort, Everyday Elegance — Shop & Hope Kuwait",
    width: 1920,
    height: 620,
  },
  {
    id: 2,
    desktopSrc: "/banner-shop-hope-2.png",
    mobileSrc: "/banner-shop-hope-2.png",
    alt: "Featured Collection — Shop & Hope Kuwait",
    width: 1920,
    height: 620,
  },
  {
    id: 3,
    desktopSrc: "/banner-shop-hope-3.png",
    mobileSrc: "/banner-shop-hope-3.png",
    alt: "Beauty, Bold & Beyond — Shop & Hope Kuwait",
    width: 1920,
    height: 620,
  },
];

const HOT_CARDS: HotCard[] = [
  {
    id: 1,
    eyebrow: "Hot list",
    title: ["Summer", "Men's Wear"],
    path: "/category/mens-wear",
    src: "/fashion-flat-baner-1.jpg",
    bg: "#f8f9fa",
  },
  {
    id: 2,
    eyebrow: "Category",
    title: ["Special", "Footwear"],
    path: "/category/special-shoes",
    src: "/fashion-flat-baner-2.jpg",
    bg: "#f8f9fa",
  },
  {
    id: 3,
    eyebrow: "Women's",
    title: ["Bags &", "Handbags"],
    path: "/category/bags-handbags",
    src: "/fashion-flat-baner-3.jpg",
    bg: "#f8f9fa",
  },
  {
    id: 4,
    eyebrow: "Seasonal",
    title: ["Women's", "Mid-Season"],
    path: "/category/womens-wear",
    src: "/fashion-flat-baner-4.jpg",
    bg: "#f8f9fa",
  },
];

const PROMO_TILES: PromoTile[] = [
  {
    id: 1,
    title: "Essential Comfort, Everyday Style",
    path: "/category/lingerie-sleepwear",
    src: "/baneney-d7.png",
    width: 900,
    height: 655,
  },
  {
    id: 2,
    title: "Glow Like Never Before",
    path: "/category/beauty",
    src: "/banner-7474.png",
    width: 900,
    height: 655,
  },
  {
    id: 3,
    title: "Unveil Your Style — Women's Handbag Collection",
    path: "/category/bags-handbags",
    src: "/banner-22-bags.png",
    width: 900,
    height: 655,
  },
];

const VIDEO_TILES: VideoTile[] = [
  { id: 1, title: "Luggages & Trolleys", path: "/category/luggages-trolleys", src: "/1.mp4" },
  { id: 2, title: "Backpacks", path: "/category/backpacks", src: "/2.mp4" },
  { id: 3, title: "Lingerie & Sleepwear", path: "/category/lingerie-sleepwear", src: "/4.mp4" },
  { id: 4, title: "Western Wear", path: "/category/western-wear", src: "/3.mp4" },
];

/* ============================================================
   HELPERS
   ============================================================ */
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
  price: string | null,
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

  if (attrLabel) {
    return `${cleanProduct} — ${attrLabel}`;
  }

  const rawVar = (variationName ?? "").trim();
  if (!rawVar) return cleanProduct;

  const escaped = cleanProduct.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = rawVar.replace(new RegExp(`^${escaped}\\s*[-–—|:]\\s*`, "i"), "").trim();

  if (!stripped || stripped.toLowerCase() === cleanProduct.toLowerCase()) {
    return cleanProduct;
  }

  return `${cleanProduct} — ${stripped}`;
}

function slugifyCategory(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* ============================================================
   ICONS
   ============================================================ */
function HeartIcon({ filled = false }: { filled?: boolean }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8Z" />
    </svg>
  );
}

function ChevronIcon({ direction }: { direction: "left" | "right" | "up" }): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {direction === "left" && <path d="m15 18-6-6 6-6" />}
      {direction === "right" && <path d="m9 18 6-6-6-6" />}
      {direction === "up" && <path d="m18 15-6-6-6 6" />}
    </svg>
  );
}

function ArrowRightIcon(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

/* ============================================================
   HERO CAROUSEL
   ============================================================ */
function HeroCarousel(): ReactNode {
  const [index, setIndex] = useState<number>(0);
  const [paused, setPaused] = useState<boolean>(false);
  const [failedIds, setFailedIds] = useState<number[]>([]);

  const slides: HeroSlide[] = HERO_SLIDES.filter((s) => !failedIds.includes(s.id));
  const activeIndex: number = slides.length > 0 ? index % slides.length : 0;

  useEffect(() => {
    if (slides.length < 2 || paused) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % slides.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [slides.length, paused]);

  const goTo = (target: number): void => {
    if (slides.length === 0) return;
    setIndex((target + slides.length) % slides.length);
  };

  const markFailed = (id: number): void => {
    setFailedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  if (slides.length === 0) {
    return (
      <section
        className="w-full aspect-video sm:aspect-1920/650 bg-[#f8f9fa] border-b border-[#e9ecef]"
        aria-hidden="true"
      />
    );
  }

  return (
    <section
      className="relative w-full overflow-hidden bg-[#f8f9fa] border-b border-[#e9ecef]"
      aria-roledescription="carousel"
      aria-label="Promotions"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div
        className="flex items-center transition-transform duration-700 ease-in-out will-change-transform"
        style={{ transform: `translate3d(-${activeIndex * 100}%, 0, 0)` }}
      >
        {slides.map((slide, idx) => (
          <div
            key={slide.id}
            className="relative w-full shrink-0 flex items-center justify-center bg-[#f8f9fa]"
          >
            <picture className="w-full block">
              <source media="(max-width: 639px)" srcSet={slide.mobileSrc} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={slide.desktopSrc}
                alt={slide.alt}
                width={slide.width}
                height={slide.height}
                loading={idx === 0 ? "eager" : "lazy"}
                decoding={idx === 0 ? "sync" : "async"}
                fetchPriority={idx === 0 ? "high" : "low"}
                onError={() => markFailed(slide.id)}
                className="w-full h-auto max-h-60 sm:max-h-[380px] lg:max-h-[540px] object-contain block mx-auto select-none"
                draggable={false}
              />
            </picture>
          </div>
        ))}
      </div>

      <Link
        href="/shop"
        aria-label="Shop collection"
        className="absolute inset-0 z-10 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#c2185b]"
      >
        <span className="sr-only">Shop collection</span>
      </Link>

      {slides.length > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous slide"
            onClick={() => goTo(activeIndex - 1)}
            className="hidden sm:flex absolute z-20 left-4 lg:left-6 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/95 text-[#212529] border border-[#e9ecef] shadow-sm items-center justify-center transition-colors hover:bg-[#c2185b] hover:text-white hover:border-[#c2185b] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2185b]"
          >
            <ChevronIcon direction="left" />
          </button>
          <button
            type="button"
            aria-label="Next slide"
            onClick={() => goTo(activeIndex + 1)}
            className="hidden sm:flex absolute z-20 right-4 lg:right-6 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/95 text-[#212529] border border-[#e9ecef] shadow-sm items-center justify-center transition-colors hover:bg-[#c2185b] hover:text-white hover:border-[#c2185b] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2185b]"
          >
            <ChevronIcon direction="right" />
          </button>

          <div className="absolute z-20 bottom-2 sm:bottom-3.5 left-1/2 -translate-x-1/2 flex items-center gap-1 sm:gap-1.5 bg-[#212529]/70 backdrop-blur-xs px-2 py-1 rounded-full">
            {slides.map((slide, i) => (
              <button
                key={slide.id}
                type="button"
                aria-label={`Go to slide ${i + 1}`}
                aria-current={i === activeIndex}
                onClick={() => goTo(i)}
                className="w-6 h-6 sm:w-7 sm:h-7 inline-flex items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <span
                  className={`block h-2 rounded-full transition-transform duration-300 ${
                    i === activeIndex ? "w-5 bg-[#ff4081]" : "w-2 bg-white/85"
                  }`}
                />
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/* ============================================================
   HOT LIST
   ============================================================ */
function HotList(): ReactNode {
  return (
    <section className="bg-white pt-5 pb-5 sm:pt-7 sm:pb-8" aria-label="Highlighted collections">
      <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
          {HOT_CARDS.map((card) => (
            <div
              key={card.id}
              className="relative overflow-hidden rounded-xl min-h-[145px] sm:min-h-[190px] lg:h-[225px] w-full border border-[#e9ecef] shadow-[0_1px_4px_rgba(33,37,41,0.04)]"
              style={{ backgroundColor: card.bg }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={card.src}
                alt=""
                width={724}
                height={600}
                loading="eager"
                decoding="async"
                aria-hidden="true"
                className="absolute right-0 top-0 h-full w-[55%] sm:w-[60%] object-cover object-center select-none pointer-events-none"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-linear-to-r from-white via-white/95 to-transparent pointer-events-none"
              />

              <div className="relative z-10 h-full px-3.5 py-4 sm:px-5 sm:py-5 flex flex-col items-start justify-center">
                <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#495057]">
                  {card.eyebrow}
                </span>
                <h2 className="mt-1 sm:mt-1.5 text-[16px] sm:text-[21px] lg:text-[24px] leading-[1.16] font-bold text-[#212529]">
                  {card.title.map((line) => (
                    <span key={line} className="block">
                      {line}
                    </span>
                  ))}
                </h2>
                <Link
                  href={card.path}
                  aria-label={`Explore ${card.title.join(" ")}`}
                  className="mt-3 sm:mt-4 inline-flex items-center justify-center h-8 sm:h-9 px-3 sm:px-4 bg-[#212529] hover:bg-[#c2185b] text-white text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider rounded-lg transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2185b]"
                >
                  Explore
                </Link>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ============================================================
   PRODUCT CARD
   ============================================================ */
interface ProductCardProps {
  product: GraphQLProduct;
  isWishlisted: boolean;
  onToggleWishlist: (product: GraphQLProduct) => void;
  onAdd: (product: GraphQLProduct) => void;
  onBuyNow: (product: GraphQLProduct) => void;
}

function ProductCard({
  product,
  isWishlisted,
  onToggleWishlist,
  onAdd,
  onBuyNow,
}: ProductCardProps): ReactNode {
  const categoryName: string = product.productCategories?.nodes?.[0]?.name ?? "Featured";
  const discount: number | null = getDiscountPercent(product.price, product.regularPrice);
  const priceNum: number | null = parseAmount(product.price);
  const regularNum: number | null = parseAmount(product.regularPrice);
  const isOutOfStock: boolean = product.stockStatus === "OUT_OF_STOCK";
  const productHref: string = `/product/${product.slug}`;

  return (
    <article className="group relative flex flex-col h-full bg-white rounded-xl border border-[#e9ecef] overflow-hidden shadow-[0_1px_4px_rgba(33,37,41,0.04)] hover:border-[#dee2e6] hover:shadow-[0_10px_24px_rgba(33,37,41,0.08)] lg:hover:-translate-y-0.5 transition-all duration-200">
      <div className="absolute top-2.5 left-2.5 z-10 flex flex-wrap gap-1">
        {discount !== null && (
          <span className="bg-[#c2185b] text-white text-[10.5px] sm:text-[11px] font-bold px-2 py-0.5 rounded-md">
            {`-${discount}%`}
          </span>
        )}
        {product.featured && (
          <span className="bg-[#212529] text-white text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md">
            Featured
          </span>
        )}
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
          onClick={() => onToggleWishlist(product)}
          aria-pressed={isWishlisted}
          aria-label={isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
          className={`absolute top-3.5 right-3.5 sm:top-4 sm:right-4 z-10 w-8 h-8 inline-flex items-center justify-center rounded-full border shadow-sm transition-colors ${
            isWishlisted
              ? "bg-[#c2185b] text-white border-[#c2185b]"
              : "bg-white/95 text-[#212529] border-[#e9ecef] hover:text-[#c2185b]"
          }`}
        >
          <HeartIcon filled={isWishlisted} />
        </button>
      </div>

      <div className="flex flex-col flex-1 p-3 sm:p-4 gap-1">
        <p className="text-[11px] font-medium text-[#495057] truncate">{categoryName}</p>

        <Link
          href={productHref}
          title={product.name}
          className="line-clamp-2 min-h-9 sm:min-h-10 text-[13px] sm:text-[15px] font-semibold leading-snug text-[#212529] hover:text-[#c2185b] transition-colors"
        >
          {product.name}
        </Link>

        {product.stockStatus && (
          <p
            className={`text-[11px] font-medium ${
              isOutOfStock ? "text-[#b02a37]" : "text-[#146c43]"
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
              <span className="text-xs font-semibold text-[#495057]">Select options</span>
            )}
            {discount !== null && regularNum !== null && (
              <span className="text-[11.5px] sm:text-[12.5px] text-[#495057] line-through">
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
                onClick={() => onAdd(product)}
                className="h-8 sm:h-10 px-1.5 border border-[#212529] bg-white hover:bg-[#f8f9fa] active:scale-[0.98] text-[#212529] text-[10.5px] sm:text-xs font-semibold uppercase rounded-lg transition-all whitespace-nowrap"
              >
                Add cart
              </button>
              <button
                type="button"
                onClick={() => onBuyNow(product)}
                className="h-8 sm:h-10 px-1.5 bg-[#c2185b] hover:bg-[#9c1248] active:scale-[0.98] text-white text-[10.5px] sm:text-xs font-semibold uppercase rounded-lg transition-all whitespace-nowrap"
              >
                Buy now
              </button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

/* ============================================================
   1. FEATURED PRODUCTS SECTION
   ============================================================ */
interface ShowcaseSectionProps {
  products: GraphQLProduct[];
  loading: boolean;
  error: string | null;
  wishlist: string[];
  onRetry: () => void;
  onAdd: (product: GraphQLProduct) => void;
  onBuyNow: (product: GraphQLProduct) => void;
  onToggleWishlist: (product: GraphQLProduct) => void;
}

function FeaturedProductsSection({
  products,
  loading,
  error,
  wishlist,
  onRetry,
  onAdd,
  onBuyNow,
  onToggleWishlist,
}: ShowcaseSectionProps): ReactNode {
  const featuredItems: GraphQLProduct[] = useMemo(() => {
    const starred = products.filter((p) => Boolean(p.featured));
    const source = starred.length > 0 ? starred : products;
    return source.slice(0, 8);
  }, [products]);

  return (
    <section className="bg-white py-7 sm:py-11" aria-labelledby="featured-products-title">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3.5 pb-4 mb-6 border-b border-[#e9ecef]">
          <div>
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#c2185b]">
              Editor&apos;s Pick · Kuwait
            </p>
            <h2
              id="featured-products-title"
              className="mt-1 text-xl sm:text-3xl font-bold text-[#212529] tracking-tight"
            >
              Featured Products
            </h2>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              href="/featured"
              className="inline-flex h-9 sm:h-10 px-4 items-center justify-center gap-1.5 rounded-lg bg-[#212529] hover:bg-[#c2185b] text-white text-xs font-semibold uppercase tracking-wide transition-colors whitespace-nowrap"
            >
              <span>View all featured</span>
              <ArrowRightIcon />
            </Link>
            <Link
              href="/shop"
              className="hidden sm:inline-flex h-10 px-4 items-center justify-center rounded-lg border border-[#dee2e6] bg-white hover:border-[#c2185b] text-[#212529] hover:text-[#c2185b] text-xs font-semibold uppercase tracking-wide transition-colors whitespace-nowrap"
            >
              Full catalog
            </Link>
          </div>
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
            <p className="mt-1 text-sm text-[#495057]">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-5 bg-[#c2185b] hover:bg-[#9c1248] text-white text-xs font-semibold uppercase tracking-wider px-6 py-3 rounded-lg transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && featuredItems.length > 0 && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {featuredItems.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                isWishlisted={wishlist.includes(product.id)}
                onToggleWishlist={onToggleWishlist}
                onAdd={onAdd}
                onBuyNow={onBuyNow}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/* ============================================================
   2. CORPORATE CATEGORY-WISE PURCHASE SECTION
   ============================================================ */
function CategoryPurchaseSection({
  products,
  loading,
  error,
  wishlist,
  onAdd,
  onBuyNow,
  onToggleWishlist,
}: Omit<ShowcaseSectionProps, "onRetry">): ReactNode {
  const [selectedSlug, setSelectedSlug] = useState<string>("ALL");

  const categories: CategorySummary[] = useMemo(() => {
    const map = new Map<string, CategorySummary>();

    for (const product of products) {
      const unitPrice = parseAmount(product.price);
      const imgUrl = product.image?.sourceUrl ?? null;

      for (const cat of product.productCategories?.nodes ?? []) {
        if (!cat.name || cat.name.toLowerCase() === "uncategorized") continue;
        const slug = (cat.slug || slugifyCategory(cat.name)).toLowerCase();
        const existing = map.get(slug);

        if (!existing) {
          map.set(slug, {
            name: cat.name,
            slug,
            count: 1,
            startingPrice: unitPrice,
            sampleImage: imgUrl,
          });
        } else {
          existing.count += 1;
          if (
            unitPrice !== null &&
            (existing.startingPrice === null || unitPrice < existing.startingPrice)
          ) {
            existing.startingPrice = unitPrice;
          }
          if (!existing.sampleImage && imgUrl) {
            existing.sampleImage = imgUrl;
          }
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [products]);

  const activeCategoryObj: CategorySummary | null = useMemo(
    () => categories.find((c) => c.slug === selectedSlug) ?? null,
    [categories, selectedSlug]
  );

  const filteredByCategory: GraphQLProduct[] = useMemo(() => {
    const list =
      selectedSlug === "ALL"
        ? products
        : products.filter((p) =>
            (p.productCategories?.nodes ?? []).some(
              (c) => (c.slug || slugifyCategory(c.name)).toLowerCase() === selectedSlug
            )
          );
    return list.slice(0, 8);
  }, [products, selectedSlug]);

  if (!loading && (error || categories.length === 0)) {
    return null;
  }

  return (
    <section
      className="bg-[#f8f9fa] py-8 sm:py-13 border-t border-[#e9ecef]"
      aria-labelledby="category-purchase-title"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 mb-6 border-b border-[#dee2e6]">
          <div>
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#495057]">
              Structured Department Directory
            </p>
            <h2
              id="category-purchase-title"
              className="mt-1 text-xl sm:text-3xl font-bold tracking-tight text-[#212529]"
            >
              Shop by Category
            </h2>
          </div>

          <Link
            href={
              activeCategoryObj
                ? `/shop?category=${encodeURIComponent(activeCategoryObj.slug)}`
                : "/shop"
            }
            className="inline-flex h-9 sm:h-10 px-4 items-center justify-center gap-1.5 rounded-lg border border-[#dee2e6] bg-white hover:border-[#c2185b] text-[#212529] hover:text-[#c2185b] text-xs font-semibold uppercase tracking-wide transition-colors w-fit whitespace-nowrap"
          >
            <span>
              {activeCategoryObj ? `Browse ${activeCategoryObj.name}` : "Explore all departments"}
            </span>
            <ArrowRightIcon />
          </Link>
        </div>

        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 mb-7">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-24 rounded-xl bg-white border border-[#e9ecef] animate-pulse"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 mb-7">
            {categories.slice(0, 8).map((cat) => {
              const isSelected = selectedSlug === cat.slug;
              return (
                <div
                  key={cat.slug}
                  className={`group flex items-center gap-3 p-3 rounded-xl border transition-all ${
                    isSelected
                      ? "bg-[#212529] border-[#212529] text-white shadow-md"
                      : "bg-white border-[#e9ecef] text-[#212529] hover:border-[#c2185b] shadow-[0_1px_3px_rgba(33,37,41,0.03)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedSlug(isSelected ? "ALL" : cat.slug)}
                    className="flex items-center gap-3 flex-1 min-w-0 text-left focus:outline-none"
                  >
                    <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden bg-[#f8f9fa] border border-[#e9ecef] shrink-0">
                      <ProtectedProductImage
                        src={cat.sampleImage}
                        alt={cat.name}
                        imgClassName="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-xs sm:text-sm font-bold truncate ${
                          isSelected ? "text-white" : "text-[#212529] group-hover:text-[#c2185b]"
                        }`}
                      >
                        {cat.name}
                      </p>
                      <p
                        className={`mt-0.5 text-[11px] font-medium ${
                          isSelected ? "text-white/80" : "text-[#6c757d]"
                        }`}
                      >
                        {cat.count} {cat.count === 1 ? "item" : "items"}
                        {cat.startingPrice !== null ? ` · From ${formatKD(cat.startingPrice)}` : ""}
                      </p>
                    </div>
                  </button>

                  <Link
                    href={`/shop?category=${encodeURIComponent(cat.slug)}`}
                    aria-label={`Open ${cat.name} department`}
                    title={`Open ${cat.name}`}
                    className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 transition-colors ${
                      isSelected
                        ? "bg-white/15 text-white hover:bg-[#c2185b]"
                        : "bg-[#f8f9fa] text-[#495057] hover:bg-[#c2185b] hover:text-white"
                    }`}
                  >
                    <ArrowRightIcon />
                  </Link>
                </div>
              );
            })}
          </div>
        )}

        {!loading && filteredByCategory.length > 0 && (
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <p className="text-xs sm:text-sm font-semibold text-[#495057]">
                {activeCategoryObj
                  ? `Showing top picks in ${activeCategoryObj.name}`
                  : "Quick purchase across all departments"}
              </p>
              {selectedSlug !== "ALL" && (
                <button
                  type="button"
                  onClick={() => setSelectedSlug("ALL")}
                  className="text-xs font-semibold text-[#c2185b] hover:underline"
                >
                  Show all categories
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
              {filteredByCategory.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  isWishlisted={wishlist.includes(product.id)}
                  onToggleWishlist={onToggleWishlist}
                  onAdd={onAdd}
                  onBuyNow={onBuyNow}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/* ============================================================
   TRENDING PROMO TILES
   ============================================================ */
function TrendingSection(): ReactNode {
  return (
    <section
      className="bg-white py-8 sm:py-13 border-y border-[#e9ecef]"
      aria-labelledby="trending-title"
    >
      <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 mb-5 sm:mb-7">
          <div>
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#495057]">
              Curated edits
            </p>
            <h2
              id="trending-title"
              className="mt-1 text-xl sm:text-3xl font-bold tracking-tight text-[#212529]"
            >
              Trending collections
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
          {PROMO_TILES.map((tile) => (
            <Link
              key={tile.id}
              href={tile.path}
              aria-label={tile.title}
              className="group block w-full overflow-hidden rounded-xl bg-white border border-[#e9ecef] shadow-[0_1px_4px_rgba(33,37,41,0.04)] hover:shadow-[0_10px_24px_rgba(33,37,41,0.08)] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2185b]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={tile.src}
                alt={tile.title}
                width={tile.width}
                height={tile.height}
                loading="lazy"
                decoding="async"
                className="w-full h-auto block object-contain transition-transform duration-500 group-hover:scale-[1.03]"
              />
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ============================================================
   VIDEO SECTION
   ============================================================ */
function VideoSection(): ReactNode {
  const sectionRef = useRef<HTMLElement>(null);
  const videoRefs = useRef<Array<HTMLVideoElement | null>>([]);
  const [shouldLoadVideos, setShouldLoadVideos] = useState<boolean>(false);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setShouldLoadVideos(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        if (visible) {
          setShouldLoadVideos(true);
          videoRefs.current.forEach((vid) => {
            if (vid) {
              vid.play().catch(() => {});
            }
          });
        } else {
          videoRefs.current.forEach((vid) => {
            if (vid && !vid.paused) {
              vid.pause();
            }
          });
        }
      },
      { rootMargin: "200px 0px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={sectionRef} className="bg-[#f8f9fa] py-8 sm:py-13" aria-labelledby="video-title">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-5 sm:mb-7">
          <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#495057]">
            Shop by style
          </p>
          <h2
            id="video-title"
            className="mt-1 text-xl sm:text-3xl font-bold tracking-tight text-[#212529]"
          >
            Featured reels
          </h2>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
          {VIDEO_TILES.map((tile, idx) => (
            <div
              key={tile.id}
              className="flex flex-col rounded-xl border border-[#e9ecef] bg-white overflow-hidden shadow-[0_1px_4px_rgba(33,37,41,0.04)]"
            >
              <div className="relative w-full aspect-[388/607] overflow-hidden bg-[#f8f9fa]">
                <video
                  ref={(el) => {
                    videoRefs.current[idx] = el;
                  }}
                  src={shouldLoadVideos ? tile.src : undefined}
                  className="absolute inset-0 w-full h-full object-cover"
                  autoPlay={shouldLoadVideos}
                  muted
                  loop
                  playsInline
                  preload={shouldLoadVideos ? "metadata" : "none"}
                  aria-label={tile.title}
                />
              </div>

              <div className="p-3 sm:p-4 flex flex-col items-center text-center gap-2 sm:gap-2.5">
                <h3 className="w-full text-xs sm:text-sm font-semibold text-[#212529] truncate">
                  {tile.title}
                </h3>

                <Link
                  href={tile.path}
                  aria-label={`Shop ${tile.title}`}
                  className="w-full inline-flex items-center justify-center h-8 sm:h-9 px-3 bg-[#212529] hover:bg-[#c2185b] text-white text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-wide rounded-lg transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2185b]"
                >
                  Shop now
                </Link>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ============================================================
   PAGE
   ============================================================ */
export default function HomePage(): ReactNode {
  const router = useRouter();
  const [products, setProducts] = useState<GraphQLProduct[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [toast, setToast] = useState<string | null>(null);
  const [wishlist, setWishlist] = useState<string[]>([]);
  const [showScrollTop, setShowScrollTop] = useState<boolean>(false);

  const [quickSelectProduct, setQuickSelectProduct] = useState<GraphQLProduct | null>(null);
  const [quickSelectAction, setQuickSelectAction] = useState<QuickSelectAction | null>(null);

  useEffect(() => {
    const onScroll = (): void => setShowScrollTop(window.scrollY > 500);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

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
    const warm = reloadKey === 0 ? getCachedGraphQL<HomeProductsData>(HOME_CACHE_KEY) : null;
    if (warm?.products?.nodes) {
      setProducts(warm.products.nodes);
      setLoading(false);
    }
    const hasWarmCache = warm !== null;

    async function loadProducts(): Promise<void> {
      try {
        if (!hasWarmCache) setLoading(true);
        setError(null);

        const data: HomeProductsData = await fetchGraphQLCached<HomeProductsData>({
          apiUrl: API_URL,
          query: PRODUCTS_QUERY,
          cacheKey: HOME_CACHE_KEY,
          signal: controller.signal,
          forceRefresh: reloadKey > 0,
        });

        const list = data.products?.nodes ?? [];
        setProducts(list);
        preloadImageBatch(
          list.map((p) => p.image?.sourceUrl),
          12
        );
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!hasWarmCache) {
          setError(err instanceof Error ? err.message : "Unable to load products.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    loadProducts();
    return () => controller.abort();
  }, [reloadKey]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const executeAddWithId = (
    slug: string,
    itemId: string,
    itemName: string,
    image: string | null,
    unitPrice: number
  ): void => {
    addToCart({
      id: itemId,
      slug,
      name: itemName,
      image,
      price: unitPrice,
    });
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
    const added: boolean = toggleWishlist({
      id: product.id,
      slug: product.slug,
      name: product.name,
      image: product.image?.sourceUrl ?? null,
      price: parseAmount(product.price) ?? 0,
    });
    setToast(added ? "Added to wishlist" : "Removed from wishlist");
  };

  return (
    <>
      <HeroCarousel />
      <HotList />
      <FeaturedProductsSection
        products={products}
        loading={loading}
        error={error}
        wishlist={wishlist}
        onRetry={() => setReloadKey((k) => k + 1)}
        onAdd={handleAddToCart}
        onBuyNow={handleBuyNow}
        onToggleWishlist={handleToggleWishlist}
      />
      <CategoryPurchaseSection
        products={products}
        loading={loading}
        error={error}
        wishlist={wishlist}
        onAdd={handleAddToCart}
        onBuyNow={handleBuyNow}
        onToggleWishlist={handleToggleWishlist}
      />
      <TrendingSection />
      <VideoSection />

      <QuickSelectModal
        product={quickSelectProduct}
        action={quickSelectAction}
        onClose={() => {
          setQuickSelectProduct(null);
          setQuickSelectAction(null);
        }}
        onConfirm={handleQuickSelectConfirm}
      />

      {showScrollTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          aria-label="Scroll to top"
          className="fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-40 w-10 h-10 rounded-full bg-white border border-[#dee2e6] text-[#212529] hover:bg-[#c2185b] hover:text-white hover:border-[#c2185b] shadow-md inline-flex items-center justify-center transition-colors"
        >
          <ChevronIcon direction="up" />
        </button>
      )}

      <div
        aria-live="polite"
        className={`fixed bottom-20 md:bottom-6 left-4 sm:left-auto sm:right-6 z-60 max-w-70 bg-[#212529] text-white text-sm font-medium px-4 py-3 rounded-lg shadow-xl flex items-center gap-2.5 transition-all duration-300 ${
          toast ? "translate-y-0 opacity-100" : "translate-y-5 opacity-0 pointer-events-none"
        }`}
      >
        <span className="w-2 h-2 rounded-full bg-[#ff4081] shrink-0" />
        <span className="line-clamp-1">{toast ?? ""}</span>
      </div>
    </>
  );
}