// app/shop/page.tsx
"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { WISHLIST_EVENT, readWishlist, toggleWishlist } from "@/lib/wishlist";
import { addToCart, formatKD, type CartItem } from "@/lib/cart";
import { EXPRESS_BUY_NOW_KEY } from "@/app/product/[slug]/product-client";
import {
  STOREFRONT_GRAPHQL_ENDPOINT,
  fetchGraphQLCached,
  getCachedGraphQL,
  preloadImageBatch,
} from "@/lib/storefront-cache";
import { SHOP_OPEN_FILTERS_EVENT } from "@/components/site-header";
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
  databaseId: number;
  name: string;
  slug: string;
  count?: number | null;
  parentDatabaseId: number | null;
}

interface GraphQLAttribute {
  name: string;
  options: string[];
}

interface GraphQLProduct extends QuickSelectProduct {
  featured?: boolean | null;
  stockStatus?: string | null;
  productCategories: { nodes: GraphQLCategory[] } | null;
  productTags?: { nodes: Array<{ name: string; slug: string }> } | null;
  attributes?: {
    nodes: GraphQLAttribute[];
  } | null;
}

interface GraphQLPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface ShopCategoriesData {
  productCategories?: {
    nodes: GraphQLCategory[];
  };
}

interface ShopProductsBatchData {
  products?: {
    pageInfo?: GraphQLPageInfo;
    nodes: GraphQLProduct[];
  };
}

interface CategoryNode {
  id: number;
  name: string;
  slug: string;
  count: number;
  children: CategoryNode[];
}

interface PriceRange {
  min: string;
  max: string;
}

interface FilterState {
  categorySlug: string | null;
  price: PriceRange;
  onSale: boolean;
  featuredOnly: boolean;
  colors: string[];
  sizes: string[];
}

interface ActiveChip {
  key: string;
  label: string;
  onRemove: () => void;
}

type SortKey = "default" | "price-asc" | "price-desc" | "name-asc";

/* ============================================================
   CONSTANTS
   ============================================================ */
const API_URL: string = STOREFRONT_GRAPHQL_ENDPOINT;
const BATCH_SIZE: number = 24;
const PARENT_VISIBLE_COUNT: number = 10;

const CATEGORIES_QUERY: string = `
  query GetShopCategories {
    productCategories(first: 100, where: { hideEmpty: true }) {
      nodes {
        databaseId
        name
        slug
        count
        parentDatabaseId
      }
    }
  }
`;

const PRODUCTS_INFINITE_QUERY: string = `
  query GetShopProductsStream(
    $first: Int!
    $after: String
    $search: String
    $category: String
    $tag: String
    $onSale: Boolean
    $featured: Boolean
    $orderby: [ProductsOrderbyInput]
  ) {
    products(
      first: $first
      after: $after
      where: {
        search: $search
        category: $category
        tag: $tag
        onSale: $onSale
        featured: $featured
        orderby: $orderby
      }
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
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
        ... on ProductWithAttributes {
          attributes {
            nodes {
              name
              options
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
            parentDatabaseId
          }
        }
        productTags {
          nodes {
            name
            slug
          }
        }
      }
    }
  }
`;

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "default", label: "Default sorting (Latest)" },
  { value: "name-asc", label: "Name: A to Z" },
  { value: "price-asc", label: "Price: Low to High" },
  { value: "price-desc", label: "Price: High to Low" },
];

const EMPTY_FILTERS: FilterState = {
  categorySlug: null,
  price: { min: "", max: "" },
  onSale: false,
  featuredOnly: false,
  colors: [],
  sizes: [],
};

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

  if (!stripped || stripped.toLowerCase() === cleanProduct.toLowerCase()) {
    return cleanProduct;
  }

  return `${cleanProduct} — ${stripped}`;
}

function formatAttributeLabel(raw: string): string {
  const cleaned = raw.replace(/[-_]+/g, " ").trim();
  if (cleaned.length <= 3 && cleaned === cleaned.toLowerCase()) {
    return cleaned.toUpperCase();
  }
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function countActiveFilters(filters: FilterState): number {
  let count = 0;
  if (filters.categorySlug !== null) count += 1;
  if (filters.price.min !== "" || filters.price.max !== "") count += 1;
  if (filters.onSale) count += 1;
  if (filters.featuredOnly) count += 1;
  count += filters.colors.length;
  count += filters.sizes.length;
  return count;
}

function buildServerCategoryTree(rawCategories: GraphQLCategory[]): CategoryNode[] {
  const byId = new Map<number, GraphQLCategory>();
  for (const cat of rawCategories) {
    if (!cat.name || cat.name.toLowerCase() === "uncategorized") continue;
    byId.set(cat.databaseId, cat);
  }

  const childrenByParent = new Map<number, GraphQLCategory[]>();
  const roots: GraphQLCategory[] = [];

  byId.forEach((cat) => {
    const parentId = cat.parentDatabaseId;
    if (!parentId || !byId.has(parentId)) {
      roots.push(cat);
    } else {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(cat);
      childrenByParent.set(parentId, list);
    }
  });

  const toNode = (cat: GraphQLCategory): CategoryNode => ({
    id: cat.databaseId,
    name: cat.name,
    slug: cat.slug.toLowerCase(),
    count: cat.count ?? 0,
    children: (childrenByParent.get(cat.databaseId) ?? [])
      .map(toNode)
      .sort((a, b) => a.name.localeCompare(b.name)),
  });

  return roots.map(toNode).sort((a, b) => a.name.localeCompare(b.name));
}

function findCategoryNameBySlug(tree: CategoryNode[], slug: string | null): string | null {
  if (!slug) return null;
  const target = slug.toLowerCase();
  for (const node of tree) {
    if (node.slug === target) return node.name;
    const foundChild = findCategoryNameBySlug(node.children, target);
    if (foundChild) return foundChild;
  }
  return slug.replace(/-/g, " ").replace(/\b\w/g, (l) => l.toUpperCase());
}

function isColorAttributeName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("color") || n.includes("colour") || n.includes("design") || n.includes("style");
}

function isSizeAttributeName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("size");
}

function extractAttributeOptions(
  products: GraphQLProduct[],
  matcher: (attrName: string) => boolean
): string[] {
  const set = new Set<string>();
  for (const product of products) {
    for (const attr of product.attributes?.nodes ?? []) {
      if (!attr?.name || !matcher(attr.name)) continue;
      for (const opt of attr.options ?? []) {
        const clean = opt.trim();
        if (clean) set.add(clean);
      }
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

function productMatchesAttributeGroup(
  product: GraphQLProduct,
  selectedValues: string[],
  matcher: (attrName: string) => boolean
): boolean {
  if (selectedValues.length === 0) return true;
  const groupOptions = (product.attributes?.nodes ?? [])
    .filter((attr) => attr?.name && matcher(attr.name))
    .flatMap((attr) => attr.options ?? [])
    .map((opt) => opt.toLowerCase().trim());

  if (groupOptions.length === 0) return false;

  return selectedValues.some((val) => groupOptions.includes(val.toLowerCase().trim()));
}

function getServerOrderBy(sort: SortKey): Array<{ field: string; order: string }> | null {
  switch (sort) {
    case "price-asc":
      return [{ field: "PRICE", order: "ASC" }];
    case "price-desc":
      return [{ field: "PRICE", order: "DESC" }];
    case "name-asc":
      return [{ field: "TITLE", order: "ASC" }];
    default:
      return null;
  }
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

function FilterIcon(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 5h18" />
      <path d="M6 12h12" />
      <path d="M10 19h4" />
    </svg>
  );
}

function CloseIcon(): ReactNode {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function UpArrowIcon(): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m18 15-6-6-6 6" />
    </svg>
  );
}

/* ============================================================
   LAYOUT COMPONENTS
   ============================================================ */
function PageBanner({ title }: { title: string }): ReactNode {
  return (
    <section className="bg-[#f8f9fa] border-b border-[#e9ecef]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-8">
        <nav aria-label="Breadcrumb" className="text-xs text-[#6c757d] mb-1.5">
          <Link href="/" className="hover:text-[#e91e63] transition-colors">
            Home
          </Link>
          <span className="mx-2">/</span>
          <span className="text-[#212529] font-medium">{title}</span>
        </nav>
        <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-[#212529]">
          {title}
        </h1>
      </div>
    </section>
  );
}

function SidebarSection({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <div className="py-4 border-b border-[#e9ecef] last:border-b-0">
      <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#212529] mb-3">
        {title}
      </h3>
      {children}
    </div>
  );
}

function CategoryList({
  tree,
  selectedSlug,
  onSelect,
}: {
  tree: CategoryNode[];
  selectedSlug: string | null;
  onSelect: (slug: string | null) => void;
}): ReactNode {
  const [expandedIds, setExpandedIds] = useState<number[]>([]);
  const [showAll, setShowAll] = useState<boolean>(false);

  const selectedParentId: number | null =
    selectedSlug === null
      ? null
      : tree.find((node) => node.children.some((c) => c.slug === selectedSlug))?.id ?? null;

  const openIds: number[] =
    selectedParentId !== null && !expandedIds.includes(selectedParentId)
      ? [...expandedIds, selectedParentId]
      : expandedIds;

  const visibleTree: CategoryNode[] = showAll ? tree : tree.slice(0, PARENT_VISIBLE_COUNT);
  const hiddenCount: number = tree.length - PARENT_VISIBLE_COUNT;

  const toggleExpanded = (id: number): void => {
    setExpandedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const itemClass = (active: boolean): string =>
    `flex-1 min-w-0 text-left py-1.5 text-[13.5px] transition-colors hover:text-[#e91e63] ${
      active ? "text-[#e91e63] font-semibold" : "text-[#495057]"
    }`;

  return (
    <ul className="text-[13.5px]">
      <li>
        <button
          type="button"
          onClick={() => onSelect(null)}
          className={`${itemClass(selectedSlug === null)} w-full flex items-center justify-between gap-2`}
        >
          <span>All products</span>
        </button>
      </li>

      {visibleTree.map((parent) => {
        const hasChildren: boolean = parent.children.length > 0;
        const isExpanded: boolean = openIds.includes(parent.id);
        const parentActive: boolean = selectedSlug === parent.slug;

        return (
          <li key={parent.id}>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onSelect(parent.slug)}
                className={`${itemClass(parentActive)} flex items-center justify-between gap-2`}
              >
                <span className="truncate">{parent.name}</span>
                {parent.count > 0 && (
                  <span className="text-xs text-[#6c757d] shrink-0">{parent.count}</span>
                )}
              </button>

              {hasChildren && (
                <button
                  type="button"
                  onClick={() => toggleExpanded(parent.id)}
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? "Collapse" : "Expand"} ${parent.name}`}
                  className="w-7 h-7 shrink-0 inline-flex items-center justify-center text-[#6c757d] hover:text-[#e91e63] transition-colors"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                    {isExpanded ? <path d="M5 12h14" /> : <path d="M12 5v14M5 12h14" />}
                  </svg>
                </button>
              )}
            </div>

            {hasChildren && isExpanded && (
              <ul className="ml-3 pl-3 border-l border-[#e9ecef] mb-1">
                {parent.children.map((child) => (
                  <li key={child.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(child.slug)}
                      className={`${itemClass(selectedSlug === child.slug)} w-full flex items-center justify-between gap-2`}
                    >
                      <span className="truncate">{child.name}</span>
                      {child.count > 0 && (
                        <span className="text-xs text-[#6c757d] shrink-0">{child.count}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}

      {hiddenCount > 0 && (
        <li className="pt-2">
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="text-xs font-semibold text-[#e91e63] hover:text-[#c2185b] transition-colors"
          >
            {showAll ? "See less" : `See more (${hiddenCount})`}
          </button>
        </li>
      )}
    </ul>
  );
}

interface FiltersPanelProps {
  categoryTree: CategoryNode[];
  availableColors: string[];
  availableSizes: string[];
  value: FilterState;
  onChange: (next: FilterState) => void;
  showPriceApplyButton: boolean;
  onApplyPrice?: () => void;
}

function FiltersPanel({
  categoryTree,
  availableColors,
  availableSizes,
  value,
  onChange,
  showPriceApplyButton,
  onApplyPrice,
}: FiltersPanelProps): ReactNode {
  const toggleInList = (list: string[], item: string): string[] =>
    list.includes(item) ? list.filter((v) => v !== item) : [...list, item];

  return (
    <div className="w-full bg-white rounded-xl border border-[#e9ecef] p-4 shadow-[0_1px_4px_rgba(33,37,41,0.03)]">
      <SidebarSection title="Categories">
        <CategoryList
          tree={categoryTree}
          selectedSlug={value.categorySlug}
          onSelect={(slug) => onChange({ ...value, categorySlug: slug })}
        />
      </SidebarSection>

      <SidebarSection title="Price (KD)">
        <div className="grid grid-cols-2 gap-2">
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            placeholder="Min"
            aria-label="Minimum price"
            value={value.price.min}
            onChange={(e) => onChange({ ...value, price: { ...value.price, min: e.target.value } })}
            className="w-full h-10 px-3 border border-[#dee2e6] rounded-lg text-sm focus:outline-none focus:border-[#e91e63]"
          />
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            placeholder="Max"
            aria-label="Maximum price"
            value={value.price.max}
            onChange={(e) => onChange({ ...value, price: { ...value.price, max: e.target.value } })}
            className="w-full h-10 px-3 border border-[#dee2e6] rounded-lg text-sm focus:outline-none focus:border-[#e91e63]"
          />
        </div>
        {showPriceApplyButton && (
          <button
            type="button"
            onClick={onApplyPrice}
            className="mt-2.5 w-full h-9 bg-[#212529] hover:bg-[#e91e63] text-white text-xs font-semibold uppercase tracking-wider rounded-lg transition-colors"
          >
            Apply price
          </button>
        )}
      </SidebarSection>

      {availableColors.length > 0 && (
        <SidebarSection title="Color / Style">
          <ul className="space-y-1 text-[13.5px] text-[#495057] max-h-60 overflow-y-auto py-1 pr-1">
            {availableColors.map((color) => (
              <li key={color}>
                <label className="flex items-center gap-2.5 cursor-pointer py-1.5 px-1.5 rounded-md hover:bg-[#f8f9fa] hover:text-[#212529]">
                  <input
                    type="checkbox"
                    checked={value.colors.includes(color)}
                    onChange={() => onChange({ ...value, colors: toggleInList(value.colors, color) })}
                    className="w-4 h-4 shrink-0 rounded accent-[#e91e63]"
                  />
                  <span className="truncate">{formatAttributeLabel(color)}</span>
                </label>
              </li>
            ))}
          </ul>
        </SidebarSection>
      )}

      {availableSizes.length > 0 && (
        <SidebarSection title="Size">
          <div className="flex flex-wrap gap-1.5">
            {availableSizes.map((size) => {
              const active = value.sizes.includes(size);
              return (
                <button
                  key={size}
                  type="button"
                  onClick={() => onChange({ ...value, sizes: toggleInList(value.sizes, size) })}
                  className={`h-8 px-3 rounded-md text-xs font-semibold border transition-colors ${
                    active
                      ? "bg-[#e91e63] border-[#e91e63] text-white"
                      : "bg-white border-[#dee2e6] text-[#495057] hover:border-[#e91e63] hover:text-[#e91e63]"
                  }`}
                >
                  {formatAttributeLabel(size)}
                </button>
              );
            })}
          </div>
        </SidebarSection>
      )}

      <SidebarSection title="Offers & Highlights">
        <div className="space-y-1">
          <label className="flex items-center gap-2.5 cursor-pointer py-1.5 px-1.5 rounded-md hover:bg-[#f8f9fa] text-[13.5px] text-[#495057]">
            <input
              type="checkbox"
              checked={value.onSale}
              onChange={(e) => onChange({ ...value, onSale: e.target.checked })}
              className="w-4 h-4 shrink-0 rounded accent-[#e91e63]"
            />
            <span>On sale only</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer py-1.5 px-1.5 rounded-md hover:bg-[#f8f9fa] text-[13.5px] text-[#495057]">
            <input
              type="checkbox"
              checked={value.featuredOnly}
              onChange={(e) => onChange({ ...value, featuredOnly: e.target.checked })}
              className="w-4 h-4 shrink-0 rounded accent-[#e91e63]"
            />
            <span>Featured picks only</span>
          </label>
        </div>
      </SidebarSection>
    </div>
  );
}

interface MobileFilterSheetProps {
  open: boolean;
  onClose: () => void;
  categoryTree: CategoryNode[];
  availableColors: string[];
  availableSizes: string[];
  applied: FilterState;
  onApply: (next: FilterState) => void;
}

function MobileFilterSheet({
  open,
  onClose,
  categoryTree,
  availableColors,
  availableSizes,
  applied,
  onApply,
}: MobileFilterSheetProps): ReactNode {
  const [draft, setDraft] = useState<FilterState>(applied);
  const [wasOpen, setWasOpen] = useState<boolean>(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(applied);
  }

  useEffect(() => {
    if (!open) return;

    const previousOverflow: string = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const draftCount: number = countActiveFilters(draft);

  return (
    <div
      className={`lg:hidden fixed inset-0 z-70 ${open ? "pointer-events-auto" : "pointer-events-none"}`}
      aria-hidden={!open}
    >
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-black/50 transition-opacity duration-300 ${
          open ? "opacity-100" : "opacity-0"
        }`}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Filters"
        className={`absolute inset-x-0 bottom-0 flex flex-col max-h-[88vh] bg-[#f8f9fa] rounded-t-2xl shadow-2xl transition-transform duration-300 ease-out ${
          open ? "translate-y-0" : "translate-y-full"
        }`}
      >
        <div className="flex items-center justify-between px-4 sm:px-5 h-14 bg-white rounded-t-2xl border-b border-[#e9ecef] shrink-0">
          <h2 className="text-[15px] font-bold text-[#212529]">
            Filters{draftCount > 0 ? ` (${draftCount})` : ""}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-[#212529] hover:text-[#e91e63] transition-colors"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4">
          <FiltersPanel
            categoryTree={categoryTree}
            availableColors={availableColors}
            availableSizes={availableSizes}
            value={draft}
            onChange={setDraft}
            showPriceApplyButton={false}
          />
        </div>

        <div className="shrink-0 flex items-center gap-3 px-4 py-3.5 border-t border-[#e9ecef] bg-white">
          <button
            type="button"
            onClick={() => setDraft(EMPTY_FILTERS)}
            disabled={draftCount === 0}
            className="h-11 px-4 border border-[#dee2e6] rounded-lg text-xs font-semibold uppercase text-[#212529] hover:border-[#e91e63] hover:text-[#e91e63] disabled:opacity-40 transition-colors"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
            className="flex-1 h-11 bg-[#e91e63] hover:bg-[#c2185b] active:scale-[0.98] text-white text-xs font-semibold uppercase rounded-lg transition-all"
          >
            Show results
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   SHOP PRODUCT CARD
   ============================================================ */
interface ShopProductCardProps {
  product: GraphQLProduct;
  isWishlisted: boolean;
  onToggleWishlist: (product: GraphQLProduct) => void;
  onAdd: (product: GraphQLProduct) => void;
  onBuyNow: (product: GraphQLProduct) => void;
}

function ShopProductCard({
  product,
  isWishlisted,
  onToggleWishlist,
  onAdd,
  onBuyNow,
}: ShopProductCardProps): ReactNode {
  const categoryName: string =
    product.productCategories?.nodes?.map((n) => n.name).join(" · ") || "Featured";
  const discount: number | null = getDiscountPercent(product.price, product.regularPrice);
  const priceNum: number | null = parseAmount(product.price);
  const regularNum: number | null = parseAmount(product.regularPrice);
  const isOutOfStock: boolean = product.stockStatus === "OUT_OF_STOCK";
  const productHref: string = `/product/${product.slug}`;

  return (
    <article className="group relative flex flex-col h-full bg-white rounded-xl border border-[#e9ecef] overflow-hidden shadow-[0_1px_4px_rgba(33,37,41,0.04)] hover:border-[#dee2e6] hover:shadow-[0_10px_24px_rgba(33,37,41,0.08)] lg:hover:-translate-y-0.5 transition-all duration-200">
      <div className="absolute top-2.5 left-2.5 z-10 flex flex-wrap gap-1">
        {discount !== null && (
          <span className="bg-[#e91e63] text-white text-[10.5px] sm:text-[11px] font-bold px-2 py-0.5 rounded-md">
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
                onClick={() => onAdd(product)}
                className="h-8 sm:h-10 px-1.5 border border-[#212529] bg-white hover:bg-[#f8f9fa] active:scale-[0.98] text-[#212529] text-[10.5px] sm:text-xs font-semibold uppercase rounded-lg transition-all whitespace-nowrap"
              >
                Add cart
              </button>
              <button
                type="button"
                onClick={() => onBuyNow(product)}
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
}

/* ============================================================
   SHOP CONTENT (TRUE CURSOR-BASED INFINITE SCROLL)
   ============================================================ */
function ShopContent(): ReactNode {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchTerm: string = (searchParams.get("search") ?? "").trim();
  const categorySlugParam: string = (searchParams.get("category") ?? "").trim().toLowerCase();
  const tagSlugParam: string = (searchParams.get("tag") ?? "").trim().toLowerCase();
  const featuredParam: boolean = searchParams.get("featured") === "1";
  const isSearching: boolean = searchTerm !== "";

  const [reloadKey, setReloadKey] = useState<number>(0);

  const [rawCategories, setRawCategories] = useState<GraphQLCategory[]>([]);
  const [products, setProducts] = useState<GraphQLProduct[]>([]);
  const [endCursor, setEndCursor] = useState<string | null>(null);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);

  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const [wishlist, setWishlist] = useState<string[]>([]);

  const [showSidebar, setShowSidebar] = useState<boolean>(true);
  const [sheetOpen, setSheetOpen] = useState<boolean>(false);
  const [showScrollTop, setShowScrollTop] = useState<boolean>(false);

  const [quickSelectProduct, setQuickSelectProduct] = useState<GraphQLProduct | null>(null);
  const [quickSelectAction, setQuickSelectAction] = useState<QuickSelectAction | null>(null);

  const [sort, setSort] = useState<SortKey>("default");
  const [filters, setFilters] = useState<FilterState>(() => ({
    ...EMPTY_FILTERS,
    categorySlug: categorySlugParam || null,
    featuredOnly: featuredParam,
  }));
  const [desktopPriceDraft, setDesktopPriceDraft] = useState<PriceRange>({ min: "", max: "" });

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const isFetchingMoreRef = useRef<boolean>(false);
  const streamGenerationRef = useRef<number>(0);

  // Sync URL params when navigating directly
  const [prevUrlSig, setPrevUrlSig] = useState<string>(
    `${searchTerm}|${categorySlugParam}|${featuredParam}`
  );
  const currentUrlSig = `${searchTerm}|${categorySlugParam}|${featuredParam}`;
  if (currentUrlSig !== prevUrlSig) {
    setPrevUrlSig(currentUrlSig);
    setFilters({
      ...EMPTY_FILTERS,
      categorySlug: categorySlugParam || null,
      featuredOnly: featuredParam,
    });
    setDesktopPriceDraft({ min: "", max: "" });
  }

  useEffect(() => {
    const onScroll = (): void => setShowScrollTop(window.scrollY > 500);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const openFromBottomBar = (): void => setSheetOpen(true);
    window.addEventListener(SHOP_OPEN_FILTERS_EVENT, openFromBottomBar);
    return () => window.removeEventListener(SHOP_OPEN_FILTERS_EVENT, openFromBottomBar);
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

  // Load full server category tree once
  useEffect(() => {
    const controller = new AbortController();
    const catCacheKey = "shop:categories:tree:v1";
    const warm = getCachedGraphQL<ShopCategoriesData>(catCacheKey);
    if (warm?.productCategories?.nodes) {
      setRawCategories(warm.productCategories.nodes);
    }

    fetchGraphQLCached<ShopCategoriesData>({
      apiUrl: API_URL,
      query: CATEGORIES_QUERY,
      cacheKey: catCacheKey,
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted && data.productCategories?.nodes) {
          setRawCategories(data.productCategories.nodes);
        }
      })
      .catch(() => {
        // Fallback: categories can still derive from loaded products
      });

    return () => controller.abort();
  }, []);

  // Build server query variables for current stream
  const buildQueryVars = useCallback(
    (afterCursor: string | null): Record<string, unknown> => ({
      first: BATCH_SIZE,
      after: afterCursor,
      search: isSearching ? searchTerm : null,
      category: filters.categorySlug || null,
      tag: tagSlugParam || null,
      onSale: filters.onSale ? true : null,
      featured: filters.featuredOnly ? true : null,
      orderby: getServerOrderBy(sort),
    }),
    [isSearching, searchTerm, filters.categorySlug, tagSlugParam, filters.onSale, filters.featuredOnly, sort]
  );

  const streamKey: string = useMemo(
    () =>
      `shop:stream:v1:${searchTerm.toLowerCase()}|${filters.categorySlug ?? "all"}|${
        tagSlugParam || "notag"
      }|${filters.onSale ? "sale" : "any"}|${filters.featuredOnly ? "feat" : "any"}|${sort}`,
    [searchTerm, filters.categorySlug, tagSlugParam, filters.onSale, filters.featuredOnly, sort]
  );

  // Initial batch load when query/filter/sort changes
  useEffect(() => {
    const controller = new AbortController();
    streamGenerationRef.current += 1;
    const gen = streamGenerationRef.current;
    isFetchingMoreRef.current = false;

    const firstBatchCacheKey = `${streamKey}:cursor:start`;
    const warm = reloadKey === 0 ? getCachedGraphQL<ShopProductsBatchData>(firstBatchCacheKey) : null;

    if (warm?.products?.nodes) {
      setProducts(warm.products.nodes);
      setEndCursor(warm.products.pageInfo?.endCursor ?? null);
      setHasNextPage(Boolean(warm.products.pageInfo?.hasNextPage));
      setInitialLoading(false);
    }

    async function loadInitialBatch(): Promise<void> {
      try {
        if (!warm) {
          setInitialLoading(true);
          setProducts([]);
        }
        setError(null);
        setLoadMoreError(null);

        const data: ShopProductsBatchData = await fetchGraphQLCached<ShopProductsBatchData>({
          apiUrl: API_URL,
          query: PRODUCTS_INFINITE_QUERY,
          variables: buildQueryVars(null),
          cacheKey: firstBatchCacheKey,
          signal: controller.signal,
          forceRefresh: reloadKey > 0,
        });

        if (controller.signal.aborted || gen !== streamGenerationRef.current) return;

        const nodes = data.products?.nodes ?? [];
        const pageInfo = data.products?.pageInfo;

        setProducts(nodes);
        setEndCursor(pageInfo?.endCursor ?? null);
        setHasNextPage(Boolean(pageInfo?.hasNextPage));
        preloadImageBatch(
          nodes.map((p) => p.image?.sourceUrl),
          12
        );
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!controller.signal.aborted && gen === streamGenerationRef.current && !warm) {
          setError(err instanceof Error ? err.message : "Unable to load products.");
        }
      } finally {
        if (!controller.signal.aborted && gen === streamGenerationRef.current) {
          setInitialLoading(false);
        }
      }
    }

    loadInitialBatch();
    return () => controller.abort();
  }, [streamKey, reloadKey, buildQueryVars]);

  // Load next batch smoothly on scroll (appends below without resetting scroll position)
  const loadNextBatch = useCallback(async (): Promise<void> => {
    if (
      initialLoading ||
      loadingMore ||
      isFetchingMoreRef.current ||
      !hasNextPage ||
      !endCursor
    ) {
      return;
    }

    isFetchingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    const gen = streamGenerationRef.current;

    try {
      const nextCacheKey = `${streamKey}:cursor:${endCursor}`;
      const data: ShopProductsBatchData = await fetchGraphQLCached<ShopProductsBatchData>({
        apiUrl: API_URL,
        query: PRODUCTS_INFINITE_QUERY,
        variables: buildQueryVars(endCursor),
        cacheKey: nextCacheKey,
      });

      if (gen !== streamGenerationRef.current) return;

      const incoming = data.products?.nodes ?? [];
      const pageInfo = data.products?.pageInfo;

      setProducts((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const uniqueIncoming = incoming.filter((item) => !seen.has(item.id));
        return uniqueIncoming.length > 0 ? [...prev, ...uniqueIncoming] : prev;
      });
      setEndCursor(pageInfo?.endCursor ?? null);
      setHasNextPage(Boolean(pageInfo?.hasNextPage && incoming.length > 0));
      preloadImageBatch(
        incoming.map((p) => p.image?.sourceUrl),
        12
      );
    } catch (err: unknown) {
      if (gen === streamGenerationRef.current) {
        setLoadMoreError(
          err instanceof Error ? err.message : "Could not load more products. Tap to retry."
        );
      }
    } finally {
      if (gen === streamGenerationRef.current) {
        isFetchingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [initialLoading, loadingMore, hasNextPage, endCursor, streamKey, buildQueryVars]);

  // IntersectionObserver triggers next batch 500px before reaching the bottom
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadNextBatch();
        }
      },
      { rootMargin: "500px 0px" }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadNextBatch]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const categoryTree: CategoryNode[] = useMemo(() => {
    if (rawCategories.length > 0) {
      return buildServerCategoryTree(rawCategories);
    }
    const derived = new Map<number, GraphQLCategory>();
    for (const p of products) {
      for (const c of p.productCategories?.nodes ?? []) {
        derived.set(c.databaseId, c);
      }
    }
    return buildServerCategoryTree(Array.from(derived.values()));
  }, [rawCategories, products]);

  const availableColors: string[] = useMemo(
    () => extractAttributeOptions(products, isColorAttributeName),
    [products]
  );
  const availableSizes: string[] = useMemo(
    () => extractAttributeOptions(products, isSizeAttributeName),
    [products]
  );

  // Client-side refinement for min/max KD price & attribute chips on streamed items
  const visibleProducts: GraphQLProduct[] = useMemo(() => {
    const min: number | null = filters.price.min === "" ? null : Number(filters.price.min);
    const max: number | null = filters.price.max === "" ? null : Number(filters.price.max);

    return products.filter((p) => {
      const amount = parseAmount(p.price);
      if (min !== null && (amount === null || amount < min)) return false;
      if (max !== null && (amount === null || amount > max)) return false;
      if (!productMatchesAttributeGroup(p, filters.colors, isColorAttributeName)) return false;
      if (!productMatchesAttributeGroup(p, filters.sizes, isSizeAttributeName)) return false;
      return true;
    });
  }, [products, filters.price, filters.colors, filters.sizes]);

  const activeChips: ActiveChip[] = useMemo(() => {
    const chips: ActiveChip[] = [];
    const catName = findCategoryNameBySlug(categoryTree, filters.categorySlug);
    if (catName) {
      chips.push({
        key: "category",
        label: `Category: ${catName}`,
        onRemove: () => {
          setFilters((prev) => ({ ...prev, categorySlug: null }));
          if (categorySlugParam) router.push("/shop");
        },
      });
    }
    if (tagSlugParam) {
      chips.push({
        key: "tag",
        label: `Tag: ${tagSlugParam}`,
        onRemove: () => router.push("/shop"),
      });
    }
    if (filters.price.min !== "" || filters.price.max !== "") {
      const minLabel = filters.price.min !== "" ? `KD ${filters.price.min}` : "Any";
      const maxLabel = filters.price.max !== "" ? `KD ${filters.price.max}` : "Any";
      chips.push({
        key: "price",
        label: `Price: ${minLabel} – ${maxLabel}`,
        onRemove: () => {
          setFilters((prev) => ({ ...prev, price: { min: "", max: "" } }));
          setDesktopPriceDraft({ min: "", max: "" });
        },
      });
    }
    if (filters.onSale) {
      chips.push({
        key: "sale",
        label: "On sale",
        onRemove: () => setFilters((prev) => ({ ...prev, onSale: false })),
      });
    }
    if (filters.featuredOnly) {
      chips.push({
        key: "featured",
        label: "Featured only",
        onRemove: () => {
          setFilters((prev) => ({ ...prev, featuredOnly: false }));
          if (featuredParam) router.push("/shop");
        },
      });
    }
    for (const c of filters.colors) {
      chips.push({
        key: `color-${c}`,
        label: `Color: ${formatAttributeLabel(c)}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, colors: prev.colors.filter((item) => item !== c) })),
      });
    }
    for (const s of filters.sizes) {
      chips.push({
        key: `size-${s}`,
        label: `Size: ${formatAttributeLabel(s)}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, sizes: prev.sizes.filter((item) => item !== s) })),
      });
    }
    return chips;
  }, [categoryTree, filters, categorySlugParam, tagSlugParam, featuredParam, router]);

  const activeFilterCount: number = activeChips.length;

  const handleDesktopChange = (next: FilterState): void => {
    setDesktopPriceDraft(next.price);
    setFilters({ ...next, price: filters.price });
  };

  const handleDesktopApplyPrice = (): void => {
    setFilters((prev) => ({ ...prev, price: desktopPriceDraft }));
  };

  const handleMobileApply = (next: FilterState): void => {
    setFilters(next);
    setDesktopPriceDraft(next.price);
  };

  const handleClearAll = (): void => {
    setFilters(EMPTY_FILTERS);
    setDesktopPriceDraft({ min: "", max: "" });
    if (categorySlugParam || tagSlugParam || featuredParam) {
      router.push("/shop");
    }
  };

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

  const bannerTitle = filters.categorySlug
    ? findCategoryNameBySlug(categoryTree, filters.categorySlug) ?? "Shop"
    : "Shop";

  return (
    <div className="w-full overflow-x-hidden">
      <PageBanner title={bannerTitle} />

      <section className="bg-white py-5 sm:py-9">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div
            className={`grid gap-6 lg:gap-8 ${
              showSidebar ? "lg:grid-cols-[260px_1fr]" : "grid-cols-1"
            }`}
          >
            {showSidebar && (
              <aside className="hidden lg:block" aria-label="Product filters">
                <div className="lg:sticky lg:top-24">
                  <FiltersPanel
                    categoryTree={categoryTree}
                    availableColors={availableColors}
                    availableSizes={availableSizes}
                    value={{ ...filters, price: desktopPriceDraft }}
                    onChange={handleDesktopChange}
                    showPriceApplyButton
                    onApplyPrice={handleDesktopApplyPrice}
                  />
                </div>
              </aside>
            )}

            <div className="min-w-0">
              {isSearching && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 bg-[#f8f9fa] border border-[#e9ecef] px-4 py-3 rounded-xl">
                  <p className="text-xs sm:text-sm text-[#495057]">
                    Search results for{" "}
                    <span className="font-semibold text-[#212529]">&quot;{searchTerm}&quot;</span>
                  </p>
                  <Link
                    href="/shop"
                    className="text-xs font-semibold uppercase tracking-wide text-[#e91e63] hover:text-[#c2185b] transition-colors"
                  >
                    Clear search
                  </Link>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 pb-4 mb-5 border-b border-[#e9ecef]">
                <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSheetOpen(true)}
                    aria-haspopup="dialog"
                    className="lg:hidden h-9 sm:h-10 px-3 sm:px-3.5 inline-flex items-center gap-1.5 sm:gap-2 border border-[#dee2e6] bg-white text-[11px] sm:text-xs font-semibold uppercase tracking-wide rounded-lg hover:border-[#e91e63] hover:text-[#e91e63] transition-colors whitespace-nowrap"
                  >
                    <FilterIcon />
                    Filters
                    {activeFilterCount > 0 && (
                      <span className="min-w-4.5 h-4.5 px-1 rounded-full bg-[#e91e63] text-white text-[10px] font-bold flex items-center justify-center">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowSidebar((prev) => !prev)}
                    className="hidden lg:inline-flex h-10 px-3.5 items-center border border-[#dee2e6] bg-white text-xs font-semibold uppercase tracking-wide rounded-lg hover:border-[#e91e63] hover:text-[#e91e63] transition-colors whitespace-nowrap"
                  >
                    {showSidebar ? "Hide filters" : "Show filters"}
                  </button>

                  <p className="text-xs sm:text-sm text-[#6c757d] truncate">
                    {initialLoading
                      ? "Loading products..."
                      : `Showing ${visibleProducts.length} ${
                          visibleProducts.length === 1 ? "product" : "products"
                        }${hasNextPage ? " · Scroll for more" : ""}`}
                  </p>
                </div>

                <select
                  aria-label="Sort products"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  className="h-9 sm:h-10 px-2.5 sm:px-3 border border-[#dee2e6] rounded-lg text-xs sm:text-sm bg-white text-[#212529] focus:outline-none focus:border-[#e91e63]"
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {activeChips.length > 0 && (
                <div className="mb-5 flex flex-wrap items-center gap-2">
                  {activeChips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={chip.onRemove}
                      className="h-8 px-3 inline-flex items-center gap-1.5 rounded-full bg-[#f8f9fa] border border-[#dee2e6] text-xs font-medium text-[#212529] hover:border-[#e91e63] hover:text-[#e91e63] transition-colors"
                    >
                      <span>{chip.label}</span>
                      <span aria-hidden="true" className="text-[#6c757d]">
                        ×
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="h-8 px-2.5 text-xs font-semibold text-[#e91e63] hover:text-[#c2185b] transition-colors"
                  >
                    Clear all
                  </button>
                </div>
              )}

              {initialLoading && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5" aria-busy="true">
                  {Array.from({ length: 9 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-85 sm:h-102.5 rounded-xl bg-[#f8f9fa] border border-[#e9ecef] animate-pulse"
                    />
                  ))}
                </div>
              )}

              {!initialLoading && error && (
                <div
                  role="alert"
                  className="max-w-xl mx-auto text-center border border-[#e9ecef] p-6 sm:p-8 bg-[#f8f9fa] rounded-xl"
                >
                  <p className="font-bold text-[#212529]">We couldn&apos;t load products.</p>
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

              {!initialLoading && !error && visibleProducts.length === 0 && !hasNextPage && (
                <div className="text-center py-12 px-4 bg-[#f8f9fa] border border-[#e9ecef] rounded-xl">
                  <p className="text-sm text-[#495057] font-medium">
                    No products match your selected filters.
                  </p>
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="mt-4 h-10 px-5 bg-[#e91e63] hover:bg-[#c2185b] text-white text-xs font-semibold uppercase tracking-wide rounded-lg transition-colors"
                  >
                    Reset filters
                  </button>
                </div>
              )}

              {!initialLoading && !error && visibleProducts.length > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5">
                  {visibleProducts.map((product) => (
                    <ShopProductCard
                      key={product.id}
                      product={product}
                      isWishlisted={wishlist.includes(product.id)}
                      onToggleWishlist={handleToggleWishlist}
                      onAdd={handleAddToCart}
                      onBuyNow={handleBuyNow}
                    />
                  ))}
                </div>
              )}

              {/* Smooth Infinite Scroll Sentinel & Status Footer (No Page Numbers) */}
              {!initialLoading && !error && (
                <div ref={sentinelRef} className="mt-8 sm:mt-10 flex flex-col items-center justify-center">
                  {loadingMore && (
                    <div className="w-full space-y-5">
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5" aria-busy="true">
                        {Array.from({ length: 3 }).map((_, i) => (
                          <div
                            key={i}
                            className="h-72 sm:h-88 rounded-xl bg-[#f8f9fa] border border-[#e9ecef] animate-pulse"
                          />
                        ))}
                      </div>
                      <p className="text-center text-xs font-medium text-[#6c757d]">
                        Loading more products...
                      </p>
                    </div>
                  )}

                  {!loadingMore && loadMoreError && (
                    <div className="text-center py-4">
                      <p className="text-xs text-[#dc3545] mb-2">{loadMoreError}</p>
                      <button
                        type="button"
                        onClick={() => void loadNextBatch()}
                        className="h-10 px-5 rounded-lg bg-[#212529] hover:bg-[#e91e63] text-white text-xs font-semibold uppercase tracking-wide transition-colors"
                      >
                        Load more products
                      </button>
                    </div>
                  )}

                  {!loadingMore && !loadMoreError && hasNextPage && (
                    <button
                      type="button"
                      onClick={() => void loadNextBatch()}
                      className="h-10 px-6 rounded-lg border border-[#dee2e6] bg-white hover:border-[#e91e63] text-xs font-semibold uppercase tracking-wider text-[#212529] hover:text-[#e91e63] transition-colors"
                    >
                      Load more products
                    </button>
                  )}

                  {!loadingMore && !hasNextPage && visibleProducts.length > 0 && (
                    <p className="py-3 text-xs text-[#6c757d]">
                      You&apos;ve reached the end of the catalog ({visibleProducts.length} items)
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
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

      <MobileFilterSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        categoryTree={categoryTree}
        availableColors={availableColors}
        availableSizes={availableSizes}
        applied={filters}
        onApply={handleMobileApply}
      />

      {showScrollTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          aria-label="Scroll to top"
          className="fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-40 w-10 h-10 rounded-full bg-white border border-[#dee2e6] text-[#212529] hover:bg-[#e91e63] hover:text-white hover:border-[#e91e63] shadow-md inline-flex items-center justify-center transition-colors"
        >
          <UpArrowIcon />
        </button>
      )}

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

export default function ShopPage(): ReactNode {
  return (
    <Suspense fallback={null}>
      <ShopContent />
    </Suspense>
  );
}