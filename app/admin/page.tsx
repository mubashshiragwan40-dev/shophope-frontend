// app/admin/page.tsx
"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import JSZip from "jszip";
import { cleanPlainText } from "@/lib/order-email";

interface OrderItemRecord {
  id?: number;
  sku?: string | null;
  name: string;
  quantity: number;
  unit_price: number | string;
  line_total: number | string;
}

interface ShippingAddressObj {
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  location_pin_url?: string;
}

interface OrderRecord {
  id: number;
  order_number: string;
  status: string;
  currency?: string;
  subtotal: number | string;
  shipping_fee: number | string;
  total: number | string;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  notes?: string;
  created_at: string;
  shipping_address?: ShippingAddressObj | null;
  items?: OrderItemRecord[];
}

interface DashboardStats {
  todayOrders: number;
  pendingProcessing: number;
  todayRevenueKd: number;
  deliveredCount: number;
  cancelledCount: number;
}

interface ProductVariationRecord {
  id: number;
  name: string;
  sku: string;
  regular_price: number | string | null;
  sale_price: number | string | null;
  stock_qty: number | null;
  image_url: string | null;
  in_stock?: boolean;
  published?: boolean;
}

interface DraftVariantRow {
  tempId: string;
  id?: number;
  name: string;
  sku: string;
  regularPrice: string;
  salePrice: string;
  stockQty: string;
  imageUrl: string;
  inStock: boolean;
  published: boolean;
}

interface ProductRecord {
  id: number;
  sku: string;
  name: string;
  product_type: "simple" | "variable";
  published: boolean;
  in_stock: boolean;
  stock_qty: number | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  primary_image: string | null;
  gallery_images?: string[];
  short_description?: string | null;
  description?: string | null;
  tags?: string[];
  meta?: {
    upsell_ids?: number[];
    cross_sell_ids?: number[];
  } | null;
  variations?: ProductVariationRecord[];
}

interface ImportResult {
  success: boolean;
  totalRowsParsed: number;
  categoriesSynced: number;
  productsImported: number;
  variationsImported: number;
}

interface BulkUploadMappingRow {
  id: string;
  originalFilename: string;
  baseKey: string;
  r2Url: string;
  status: "uploaded" | "error";
  error?: string;
  matchedProduct?: string;
}

const SAMPLE_CSV = `Type,SKU,Name,Published,Is featured?,Short description,Description,In stock?,Stock,Regular price,Sale price,Categories,Images,Attribute 1 name,Attribute 1 value(s)
simple,SH-ABAYA-01,Classic Black Abaya,1,1,Soft crepe abaya,Full length modest abaya for Kuwait weather,1,25,14.500,11.900,Abayas > Modest Wear,https://cdn.shophope.online/products/abaya-1.webp,Size,"S, M, L, XL"
variation,SH-ABAYA-01-M,Classic Black Abaya - M,1,0,,,1,10,14.500,11.900,Abayas > Modest Wear,https://cdn.shophope.online/products/abaya-1.webp,Size,M`;

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

function moneyNum(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

function getEffectiveStockQty(prod: ProductRecord): number | null {
  const vars = prod.variations || [];
  if (vars.length > 0) {
    const withQty = vars.filter(
      (v) =>
        v.stock_qty !== null &&
        v.stock_qty !== undefined &&
        Number.isFinite(Number(v.stock_qty))
    );
    if (withQty.length > 0) {
      return withQty.reduce((sum, v) => sum + Number(v.stock_qty || 0), 0);
    }
  }
  return prod.stock_qty !== null &&
    prod.stock_qty !== undefined &&
    Number.isFinite(Number(prod.stock_qty))
    ? Number(prod.stock_qty)
    : null;
}

function getDisplayStock(prod: ProductRecord): string {
  const effective = getEffectiveStockQty(prod);
  return effective !== null ? String(effective) : "∞";
}

function isLowStockProduct(prod: ProductRecord): boolean {
  const vars = prod.variations || [];
  if (vars.length > 0) {
    const total = getEffectiveStockQty(prod);
    if (total !== null && total <= 2) return true;
    return vars.some(
      (v) =>
        (v.published ?? true) &&
        v.stock_qty !== null &&
        v.stock_qty !== undefined &&
        Number(v.stock_qty) <= 2
    );
  }
  return prod.stock_qty !== null && Number(prod.stock_qty) <= 2;
}

function phoneDigits(raw: string | undefined): string {
  const d = String(raw || "").replace(/\D/g, "");
  return d.length >= 8 ? d.slice(-8) : d;
}

function normalizeMatchKey(raw: string): string {
  return raw
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^/.]+$/, "")
    .trim()
    .toLowerCase();
}

function guessMimeFromName(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".avif")) return "image/avif";
  return "image/jpeg";
}

function extractVariantLabel(rawName: string | null | undefined, parentName?: string): string {
  const cleaned = cleanPlainText(rawName);
  if (!cleaned) return "";
  const cleanParent = cleanPlainText(parentName);
  if (cleanParent && cleaned.toLowerCase().startsWith(cleanParent.toLowerCase())) {
    const rest = cleaned.slice(cleanParent.length).replace(/^[\s\-–—:|]+/, "").trim();
    if (rest) return rest;
  }
  const dashSplit = cleaned.split(/\s[-–—]\s/);
  if (dashSplit.length > 1) {
    const tail = dashSplit[dashSplit.length - 1].trim();
    if (tail && tail.length <= 42) return tail;
  }
  return cleaned;
}

function escapeLabelHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildWhatsAppLink(order: OrderRecord): string {
  const digits = String(order.customer_phone || "").replace(/\D/g, "");
  const waDigits = /^[569]\d{7}$/.test(digits) ? `965${digits}` : digits;
  const text = `Hello ${cleanPlainText(order.customer_name)}, regarding your Shop & Hope order #${order.order_number} (KD ${moneyNum(order.total).toFixed(3)}). Could you please share your WhatsApp/Google Maps location pin for delivery?`;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(text)}`;
}

function buildThermalLabelsPopupHtml(list: OrderRecord[]): string {
  const cardsHtml = list
    .map((po, index) => {
      const addr = po.shipping_address || {};
      const itemsHtml = (po.items || [])
        .map((it) => {
          const itemTitle = escapeLabelHtml(cleanPlainText(it.name));
          const skuPart = it.sku ? ` <span class="sku">[${escapeLabelHtml(it.sku)}]</span>` : "";
          return `<div class="item-row"><span class="item-name">${itemTitle}${skuPart}</span><strong class="item-qty">×${Number(it.quantity || 1)}</strong></div>`;
        })
        .join("");

      const pageBreakClass = index < list.length - 1 ? " page-break" : "";

      return `
        <section class="label-sheet${pageBreakClass}">
          <div>
            <header class="label-header">
              <div class="store-name">Shop &amp; Hope Kuwait</div>
              <div class="store-phone">+965 99429456</div>
            </header>

            <div class="order-banner">
              <span class="order-tag">ORDER #</span>
              <span class="order-num">#${escapeLabelHtml(po.order_number)}</span>
            </div>

            <div class="customer-box">
              <div><strong>Customer:</strong> ${escapeLabelHtml(cleanPlainText(po.customer_name))}</div>
              <div><strong>Phone:</strong> ${escapeLabelHtml(po.customer_phone)}</div>
              <div><strong>Gov / Area:</strong> ${escapeLabelHtml(addr.state || "-")} — ${escapeLabelHtml(addr.city || "-")}</div>
              <div><strong>Address:</strong> ${escapeLabelHtml(addr.address_1 || "")}${addr.address_2 ? `, ${escapeLabelHtml(addr.address_2)}` : ""}</div>
              ${addr.location_pin_url ? `<div class="pin-line"><strong>Pin:</strong> ${escapeLabelHtml(addr.location_pin_url)}</div>` : ""}
            </div>

            <div class="items-box">
              <div class="items-title">Items (${(po.items || []).reduce((acc, r) => acc + Number(r.quantity || 1), 0)})</div>
              ${itemsHtml || `<div class="item-row">Order #${escapeLabelHtml(po.order_number)}</div>`}
            </div>
          </div>

          <footer class="cod-box">
            <span class="cod-label">CASH ON DELIVERY</span>
            <span class="cod-amount">COD: KD ${moneyNum(po.total).toFixed(3)}</span>
          </footer>
        </section>
      `;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Shipping Labels — Shop &amp; Hope Kuwait</title>
  <style>
    * { box-sizing: border-box; }
    @page { size: 4in 6in; margin: 0; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f1f5f9;
      font-family: Arial, Helvetica, sans-serif;
      color: #111827;
    }
    .label-sheet {
      width: 4in;
      height: 6in;
      margin: 0 auto;
      padding: 12px;
      background: #ffffff;
      border: 1.5px solid #111827;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 5px;
      break-inside: avoid;
      page-break-inside: avoid;
      overflow: hidden;
    }
    .label-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 1.5px solid #111827;
      padding-bottom: 4px;
      gap: 6px;
    }
    .store-name { font-size: 12px; font-weight: 800; white-space: normal; word-break: break-word; }
    .store-phone { font-size: 10px; font-weight: 700; white-space: nowrap; }
    .order-banner {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #111827;
      color: #ffffff;
      padding: 5px 8px;
      border-radius: 4px;
      margin-top: 5px;
    }
    .order-tag { font-size: 9.5px; font-weight: 700; letter-spacing: 0.05em; }
    .order-num { font-size: 15px; font-weight: 900; font-family: monospace; white-space: normal; word-break: break-word; }
    .customer-box { font-size: 10px; line-height: 1.32; border-bottom: 1px dashed #374151; padding: 5px 0; white-space: normal; word-break: break-word; }
    .customer-box > div { margin-bottom: 2px; }
    .pin-line { font-size: 9.5px; word-break: break-all; }
    .items-box { font-size: 10px; line-height: 1.25; padding-top: 4px; white-space: normal; word-break: break-word; }
    .items-title { font-weight: 800; text-transform: uppercase; font-size: 9.5px; margin-bottom: 3px; border-bottom: 1px solid #d1d5db; padding-bottom: 2px; }
    .item-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 6px; padding: 1.5px 0; border-bottom: 1px dotted #e5e7eb; }
    .item-name { flex: 1; font-size: 10px; line-height: 1.22; white-space: normal; word-break: break-word; }
    .sku { color: #4b5563; font-size: 9px; }
    .item-qty { white-space: nowrap; font-size: 10px; }
    .cod-box {
      border: 2px solid #111827;
      background: #f9fafb;
      padding: 6px 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-radius: 4px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .cod-label { font-size: 10px; font-weight: 800; letter-spacing: 0.04em; }
    .cod-amount { font-size: 15px; font-weight: 900; white-space: nowrap; }
    @media print {
      @page { size: 4in 6in; margin: 0; }
      html, body { background: #ffffff; padding: 0; margin: 0; }
      .label-sheet { margin: 0; width: 4in; height: 6in; padding: 12px; border: 1.5px solid #000000; break-inside: avoid; page-break-inside: avoid; }
      .page-break { break-after: page; page-break-after: always; }
    }
  </style>
</head>
<body>
  ${cardsHtml}
  <script>
    window.addEventListener("load", function () {
      setTimeout(function () { window.print(); }, 150);
    });
  </script>
</body>
</html>`;
}

function VisualProductPicker({
  label,
  candidates,
  selectedIds,
  onToggle,
}: {
  label: string;
  candidates: ProductRecord[];
  selectedIds: number[];
  onToggle: (id: number) => void;
}): ReactNode {
  const [search, setSearch] = useState<string>("");

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (p) =>
        cleanPlainText(p.name).toLowerCase().includes(q) ||
        String(p.sku || "").toLowerCase().includes(q)
    );
  }, [candidates, search]);

  return (
    <div className="bg-[#f8f9fa] border border-[#dee2e6] rounded-xl p-3 space-y-2 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase text-[#212529]">
          {label} ({selectedIds.length} selected)
        </span>
      </div>
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search product by name or SKU..."
        className="w-full h-8 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
      />
      <div className="max-h-44 overflow-y-auto divide-y divide-[#e9ecef] bg-white border border-[#e9ecef] rounded-lg">
        {visibleItems.map((item) => {
          const checked = selectedIds.includes(item.id);
          const displayPrice =
            item.sale_price !== null && item.sale_price !== undefined
              ? moneyNum(item.sale_price)
              : moneyNum(item.regular_price);
          return (
            <label
              key={item.id}
              className={`flex items-center gap-2.5 p-2 cursor-pointer text-xs transition-colors ${
                checked ? "bg-[#fff5f8]" : "hover:bg-[#f8f9fa]"
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggle(item.id)}
                className="accent-[#e91e63] shrink-0"
              />
              {item.primary_image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={item.primary_image}
                  alt={cleanPlainText(item.name)}
                  className="w-10 h-10 rounded object-cover border border-[#e9ecef] shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded bg-[#f1f3f5] shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-[#212529] truncate">
                  {cleanPlainText(item.name)}
                </p>
                <p className="text-[11px] text-[#6c757d] truncate">
                  {item.sku} · <strong className="text-[#212529]">KD {displayPrice.toFixed(3)}</strong>
                </p>
              </div>
            </label>
          );
        })}
        {visibleItems.length === 0 && (
          <p className="p-3 text-center text-xs text-[#6c757d]">No matching products.</p>
        )}
      </div>
    </div>
  );
}

export default function AdminDashboardPage(): ReactNode {
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [adminEmail, setAdminEmail] = useState<string>("mubashshiragwan40@gmail.com");
  const [loginIdentifier, setLoginIdentifier] = useState<string>("mubashshiragwan40@gmail.com");
  const [passwordInput, setPasswordInput] = useState<string>("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<"orders" | "products" | "csv">("orders");
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Orders & Analytics state
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [stats, setStats] = useState<DashboardStats>({
    todayOrders: 0,
    pendingProcessing: 0,
    todayRevenueKd: 0,
    deliveredCount: 0,
    cancelledCount: 0,
  });
  const [loadingOrders, setLoadingOrders] = useState<boolean>(false);
  const [selectedOrderIds, setSelectedOrderIds] = useState<number[]>([]);
  const [pinDrafts, setPinDrafts] = useState<Record<number, string>>({});
  const [statusDrafts, setStatusDrafts] = useState<Record<number, string>>({});
  const [orderSearch, setOrderSearch] = useState<string>("");
  const [orderStatusFilter, setOrderStatusFilter] = useState<string>("all");

  // Manual Order state
  const [showManualForm, setShowManualForm] = useState<boolean>(false);
  const [mName, setMName] = useState<string>("");
  const [mPhone, setMPhone] = useState<string>("+965");
  const [mEmail, setMEmail] = useState<string>("");
  const [mGov, setMGov] = useState<string>("Hawalli");
  const [mArea, setMArea] = useState<string>("Salmiya");
  const [mBlock, setMBlock] = useState<string>("");
  const [mStreet, setMStreet] = useState<string>("");
  const [mBuilding, setMBuilding] = useState<string>("");
  const [mDiscount, setMDiscount] = useState<string>("0");
  const [mNotes, setMNotes] = useState<string>("");
  const [mItemName, setMItemName] = useState<string>("");
  const [mItemQty, setMItemQty] = useState<string>("1");
  const [mItemPrice, setMItemPrice] = useState<string>("5.000");
  const [mSendEmail, setMSendEmail] = useState<boolean>(true);
  const [creatingManual, setCreatingManual] = useState<boolean>(false);

  // Products state
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [loadingProducts, setLoadingProducts] = useState<boolean>(false);
  const [productSearch, setProductSearch] = useState<string>("");
  const [productFilter, setProductFilter] = useState<"all" | "low_stock" | "hidden">("all");
  const [selectedProductIds, setSelectedProductIds] = useState<number[]>([]);
  const [productPageSize, setProductPageSize] = useState<number>(10);
  const [productPage, setProductPage] = useState<number>(1);
  const [bulkDeletingProducts, setBulkDeletingProducts] = useState<boolean>(false);

  // Add Product form state
  const [pName, setPName] = useState<string>("");
  const [pSku, setPSku] = useState<string>("");
  const [pCategory, setPCategory] = useState<string>("Fashion & Apparel");
  const [pDescription, setPDescription] = useState<string>("");
  const [pRegPrice, setPRegPrice] = useState<string>("");
  const [pSalePrice, setPSalePrice] = useState<string>("");
  const [pStock, setPStock] = useState<string>("10");
  const [pGallery, setPGallery] = useState<string[]>([]);
  const [pUpsellIds, setPUpsellIds] = useState<number[]>([]);
  const [pCrossSellIds, setPCrossSellIds] = useState<number[]>([]);
  const [pVariants, setPVariants] = useState<DraftVariantRow[]>([]);
  const [vName, setVName] = useState<string>("");
  const [vSku, setVSku] = useState<string>("");
  const [vRegPrice, setVRegPrice] = useState<string>("");
  const [vSalePrice, setVSalePrice] = useState<string>("");
  const [vStock, setVStock] = useState<string>("5");
  const [vImage, setVImage] = useState<string>("");
  const [savingProduct, setSavingProduct] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);

  // Full Product Edit Modal state
  const [editingProduct, setEditingProduct] = useState<ProductRecord | null>(null);
  const [editName, setEditName] = useState<string>("");
  const [editRegPrice, setEditRegPrice] = useState<string>("");
  const [editSalePrice, setEditSalePrice] = useState<string>("");
  const [editStock, setEditStock] = useState<string>("");
  const [editDesc, setEditDesc] = useState<string>("");
  const [editCategory, setEditCategory] = useState<string>("");
  const [editGallery, setEditGallery] = useState<string[]>([]);
  const [editUpsellIds, setEditUpsellIds] = useState<number[]>([]);
  const [editCrossSellIds, setEditCrossSellIds] = useState<number[]>([]);
  const [editVariantsList, setEditVariantsList] = useState<DraftVariantRow[]>([]);
  const [editDeletedVariantIds, setEditDeletedVariantIds] = useState<number[]>([]);
  const [editNewVarName, setEditNewVarName] = useState<string>("");
  const [editNewVarPrice, setEditNewVarPrice] = useState<string>("");
  const [editNewVarSalePrice, setEditNewVarSalePrice] = useState<string>("");
  const [editNewVarStock, setEditNewVarStock] = useState<string>("5");
  const [editNewVarImage, setEditNewVarImage] = useState<string>("");
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // CSV & Bulk R2 Media Hub state
  const [csvText, setCsvText] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [importing, setImporting] = useState<boolean>(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [uploadingImg, setUploadingImg] = useState<boolean>(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkRows, setBulkRows] = useState<BulkUploadMappingRow[]>([]);
  const [bulkDragActive, setBulkDragActive] = useState<boolean>(false);
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);
  const [autoMatching, setAutoMatching] = useState<boolean>(false);

  const loadOrders = useCallback(async (): Promise<void> => {
    setLoadingOrders(true);
    try {
      const res = await fetch("/api/admin/orders", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load orders");
      const list = (data.orders || []) as OrderRecord[];
      setOrders(list);
      if (data.stats) setStats(data.stats as DashboardStats);

      const nextPins: Record<number, string> = {};
      const nextStatuses: Record<number, string> = {};
      for (const o of list) {
        nextPins[o.id] = o.shipping_address?.location_pin_url || "";
        nextStatuses[o.id] = o.status;
      }
      setPinDrafts(nextPins);
      setStatusDrafts(nextStatuses);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load orders.");
    } finally {
      setLoadingOrders(false);
    }
  }, []);

  const loadProducts = useCallback(async (): Promise<void> => {
    setLoadingProducts(true);
    try {
      const res = await fetch("/api/admin/products", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load products");
      setProducts((data.products || []) as ProductRecord[]);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load products.");
    } finally {
      setLoadingProducts(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/admin/auth", { cache: "no-store" });
        const data = await res.json();
        setAuthenticated(Boolean(data.authenticated));
        if (data.adminEmail) {
          setAdminEmail(String(data.adminEmail));
          setLoginIdentifier(String(data.adminEmail));
        }
      } catch {
        setAuthenticated(false);
      } finally {
        setAuthChecked(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    void loadOrders();
    void loadProducts();
  }, [authenticated, loadOrders, loadProducts]);

  const handleLogin = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setAuthError(null);
    setLoggingIn(true);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: loginIdentifier,
          password: passwordInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Login failed");
      setAuthenticated(true);
      if (data.adminEmail) setAdminEmail(String(data.adminEmail));
      setPasswordInput("");
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    await fetch("/api/admin/auth", { method: "DELETE" });
    setAuthenticated(false);
    setOrders([]);
    setProducts([]);
  };

  const uploadSingleFileToR2 = async (file: File): Promise<string> => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("folder", "products");
    const res = await fetch("/api/media/upload", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Upload failed for ${file.name}`);
    return String(data.url);
  };

  const uploadGalleryFiles = async (files: FileList | File[]): Promise<string[]> => {
    const urls: string[] = [];
    setUploadingImg(true);
    setErrorMsg(null);
    try {
      for (const file of Array.from(files)) {
        const url = await uploadSingleFileToR2(file);
        urls.push(url);
      }
      return urls;
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Image upload failed.");
      return urls;
    } finally {
      setUploadingImg(false);
    }
  };

  const handleBulkMediaInput = async (incomingFiles: FileList | File[]): Promise<void> => {
    const rawList = Array.from(incomingFiles);
    if (rawList.length === 0) return;

    setUploadingImg(true);
    setErrorMsg(null);
    setBannerMsg(null);

    try {
      const extractedImages: File[] = [];

      for (const item of rawList) {
        if (item.name.toLowerCase().endsWith(".zip")) {
          const zip = await JSZip.loadAsync(item);
          const entries = Object.values(zip.files);
          for (const entry of entries) {
            if (entry.dir) continue;
            if (entry.name.startsWith("__MACOSX/") || entry.name.split("/").pop()?.startsWith(".")) {
              continue;
            }
            if (!IMAGE_EXT_REGEX.test(entry.name)) continue;

            const cleanName = entry.name.split("/").pop() || entry.name;
            const blob = await entry.async("blob");
            const imgFile = new File([blob], cleanName, {
              type: guessMimeFromName(cleanName),
            });
            extractedImages.push(imgFile);
          }
        } else if (
          IMAGE_EXT_REGEX.test(item.name) ||
          String(item.type || "").startsWith("image/")
        ) {
          if (!item.name.startsWith(".")) {
            extractedImages.push(item);
          }
        }
      }

      if (extractedImages.length === 0) {
        setErrorMsg("No JPG, PNG, or WebP images found in the selected files/folder/ZIP.");
        return;
      }

      setBulkProgress({ done: 0, total: extractedImages.length });

      const CONCURRENCY = 4;
      let completed = 0;

      for (let i = 0; i < extractedImages.length; i += CONCURRENCY) {
        const batch = extractedImages.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (file, bIdx): Promise<BulkUploadMappingRow> => {
            const cleanFilename = file.name.replace(/^.*[\\/]/, "");
            try {
              const url = await uploadSingleFileToR2(file);
              return {
                id: `${Date.now()}-${i + bIdx}-${cleanFilename}`,
                originalFilename: cleanFilename,
                baseKey: normalizeMatchKey(cleanFilename),
                r2Url: url,
                status: "uploaded",
              };
            } catch (err: unknown) {
              return {
                id: `${Date.now()}-${i + bIdx}-${cleanFilename}`,
                originalFilename: cleanFilename,
                baseKey: normalizeMatchKey(cleanFilename),
                r2Url: "",
                status: "error",
                error: err instanceof Error ? err.message : "Upload failed",
              };
            } finally {
              completed += 1;
              setBulkProgress({ done: completed, total: extractedImages.length });
            }
          })
        );

        setBulkRows((prev) => [...batchResults, ...prev]);
      }

      setBannerMsg(`Processed ${extractedImages.length} image(s) into WebP & uploaded to Cloudflare R2!`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Bulk upload failed.");
    } finally {
      setUploadingImg(false);
      setBulkProgress(null);
    }
  };

  const handleDownloadMappingCsv = (): void => {
    const validRows = bulkRows.filter((r) => r.status === "uploaded" && r.r2Url);
    if (validRows.length === 0) return;

    const csvLines = [
      ["Filename", "SKU / Base Name", "R2 WebP URL", "Matched Catalog Item"],
      ...validRows.map((r) => [
        r.originalFilename,
        r.baseKey,
        r.r2Url,
        r.matchedProduct || "",
      ]),
    ];

    const csvContent = csvLines
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shophope-r2-url-mapping-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAutoMatchSkuToCatalog = async (): Promise<void> => {
    const validRows = bulkRows.filter((r) => r.status === "uploaded" && r.r2Url);
    if (validRows.length === 0) return;

    setAutoMatching(true);
    setErrorMsg(null);
    setBannerMsg(null);

    try {
      const urlMap = new Map<string, string[]>();
      for (const r of validRows) {
        const keys = new Set<string>([r.baseKey]);
        const strippedSuffix = r.baseKey.replace(/[-_](\d+)$/, "").replace(/\s*\(\d+\)$/, "").trim();
        if (strippedSuffix) keys.add(strippedSuffix);

        for (const k of keys) {
          const list = urlMap.get(k) || [];
          if (!list.includes(r.r2Url)) list.push(r.r2Url);
          urlMap.set(k, list);
        }
      }

      let matchedCount = 0;
      const matchedSummaryByRowId = new Map<string, string>();

      for (const prod of products) {
        const prodSkuKey = normalizeMatchKey(prod.sku || "");
        const prodNameKey = normalizeMatchKey(cleanPlainText(prod.name));
        const prodUrls =
          (prodSkuKey && urlMap.get(prodSkuKey)) ||
          (prodNameKey && urlMap.get(prodNameKey)) ||
          [];

        const updatedVariations: Array<{
          id: number;
          name: string;
          sku?: string;
          regular_price: number | null;
          sale_price: number | null;
          stock_qty: number | null;
          image_url: string | null;
          in_stock: boolean;
          published: boolean;
        }> = [];

        let variantMatched = false;

        for (const v of prod.variations || []) {
          const vSkuKey = normalizeMatchKey(v.sku || "");
          const vUrls = (vSkuKey && urlMap.get(vSkuKey)) || [];
          if (vUrls.length > 0) {
            variantMatched = true;
            updatedVariations.push({
              id: v.id,
              name: extractVariantLabel(v.name, prod.name) || v.name,
              sku: v.sku || undefined,
              regular_price: v.regular_price !== null ? Number(v.regular_price) : null,
              sale_price: v.sale_price !== null ? Number(v.sale_price) : null,
              stock_qty: v.stock_qty !== null ? Number(v.stock_qty) : null,
              image_url: vUrls[0],
              in_stock: v.in_stock ?? true,
              published: v.published ?? true,
            });
            for (const r of validRows) {
              if (vUrls.includes(r.r2Url)) {
                matchedSummaryByRowId.set(r.id, `Variant: ${v.sku || v.name}`);
              }
            }
          }
        }

        if (prodUrls.length > 0 || variantMatched) {
          const mergedGallery =
            prodUrls.length > 0
              ? Array.from(new Set([...prodUrls, ...(prod.gallery_images || [])]))
              : prod.gallery_images || [];

          const res = await fetch("/api/admin/products", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: prod.id,
              ...(prodUrls.length > 0
                ? {
                    primary_image: prodUrls[0],
                    gallery_images: mergedGallery,
                  }
                : {}),
              ...(updatedVariations.length > 0 ? { updatedVariations } : {}),
            }),
          });

          if (res.ok) {
            matchedCount += 1;
            for (const r of validRows) {
              if (prodUrls.includes(r.r2Url)) {
                matchedSummaryByRowId.set(r.id, `Product: ${prod.sku} (${cleanPlainText(prod.name)})`);
              }
            }
          }
        }
      }

      setBulkRows((prev) =>
        prev.map((row) => ({
          ...row,
          matchedProduct: matchedSummaryByRowId.get(row.id) || row.matchedProduct,
        }))
      );

      if (matchedCount > 0) {
        setBannerMsg(`Auto-matched & attached R2 images to ${matchedCount} product(s)/variant(s) in catalog!`);
        await loadProducts();
      } else {
        setBannerMsg(
          "No matching SKUs found in existing products. Rename your Canva files to match product SKUs (e.g. SH-ABAYA-01.png) or download the URL Mapping CSV."
        );
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Auto-match SKU failed.");
    } finally {
      setAutoMatching(false);
    }
  };

  const phoneOrderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of orders) {
      const key = phoneDigits(o.customer_phone);
      if (key) map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [orders]);

  const lowStockProducts = useMemo(() => {
    return products.filter((p) => isLowStockProduct(p));
  }, [products]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return orders.filter((o) => {
      const matchesStatus =
        orderStatusFilter === "all" ||
        String(o.status || "").toLowerCase() === orderStatusFilter.toLowerCase();
      if (!matchesStatus) return false;
      if (!q) return true;
      return (
        String(o.order_number || "").toLowerCase().includes(q) ||
        cleanPlainText(o.customer_name).toLowerCase().includes(q) ||
        String(o.customer_phone || "").toLowerCase().includes(q)
      );
    });
  }, [orders, orderSearch, orderStatusFilter]);

  const allVisibleSelected =
    filteredOrders.length > 0 && filteredOrders.every((o) => selectedOrderIds.includes(o.id));

  const toggleSelectAllVisible = (): void => {
    if (allVisibleSelected) {
      const visibleSet = new Set(filteredOrders.map((o) => o.id));
      setSelectedOrderIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const merged = new Set([...selectedOrderIds, ...filteredOrders.map((o) => o.id)]);
      setSelectedOrderIds(Array.from(merged));
    }
  };

  const handleUpdateOrder = async (order: OrderRecord): Promise<void> => {
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: order.id,
          status: statusDrafts[order.id] ?? order.status,
          locationPinUrl: pinDrafts[order.id] ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update order");
      setBannerMsg(`Order #${order.order_number} updated & customer notified.`);
      await loadOrders();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update order.");
    }
  };

  const handleDeleteOrder = async (order: OrderRecord): Promise<void> => {
    if (!window.confirm(`Delete order #${order.order_number}?`)) return;
    setBannerMsg(null);
    setErrorMsg(null);
    const res = await fetch(`/api/admin/orders?id=${order.id}`, { method: "DELETE" });
    if (res.ok) {
      setSelectedOrderIds((prev) => prev.filter((id) => id !== order.id));
      setBannerMsg(`Order #${order.order_number} deleted.`);
      await loadOrders();
    } else {
      const data = await res.json().catch(() => ({}));
      setErrorMsg(data.error || "Failed to delete order.");
    }
  };

  const handleCreateManualOrder = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBannerMsg(null);
    setErrorMsg(null);
    setCreatingManual(true);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerName: mName,
          customerPhone: mPhone,
          customerEmail: mEmail || undefined,
          governorate: mGov,
          area: mArea,
          block: mBlock,
          street: mStreet,
          building: mBuilding,
          discountKd: Number(mDiscount || 0),
          notes: mNotes,
          sendConfirmationEmail: mSendEmail,
          items: [
            {
              name: mItemName || "Manual Item",
              quantity: Math.max(1, Number(mItemQty || 1)),
              unitPrice: Number(mItemPrice || 0),
            },
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create manual order");
      setBannerMsg(`Manual order #${data.order?.order_number} created!`);
      setShowManualForm(false);
      setMName("");
      setMItemName("");
      await loadOrders();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create manual order.");
    } finally {
      setCreatingManual(false);
    }
  };

  const triggerPrintLabels = (list: OrderRecord[]): void => {
    if (list.length === 0) return;
    setErrorMsg(null);
    const popup = window.open("", "_blank", "width=460,height=680,scrollbars=yes");
    if (!popup) {
      setErrorMsg("Popup blocked by browser. Please allow popups for shophope.online to print labels.");
      return;
    }
    popup.document.open();
    popup.document.write(buildThermalLabelsPopupHtml(list));
    popup.document.close();
    popup.focus();
  };

  const exportDriverManifestCsv = (): void => {
    const target =
      selectedOrderIds.length > 0
        ? orders.filter((o) => selectedOrderIds.includes(o.id))
        : filteredOrders.filter((o) => o.status !== "cancelled");

    const rows = [
      ["Order #", "Customer", "Phone", "Governorate", "Area", "Address", "Pin URL", "COD (KD)", "Status"],
      ...target.map((o) => [
        o.order_number,
        cleanPlainText(o.customer_name),
        o.customer_phone,
        o.shipping_address?.state || "",
        o.shipping_address?.city || "",
        o.shipping_address?.address_1 || "",
        o.shipping_address?.location_pin_url || "",
        moneyNum(o.total).toFixed(3),
        o.status,
      ]),
    ];

    const csv = rows
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `driver-manifest-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddSingleProduct = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBannerMsg(null);
    setErrorMsg(null);
    setSavingProduct(true);
    try {
      const res = await fetch("/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: pName,
          sku: pSku || undefined,
          description: pDescription || undefined,
          short_description: pDescription ? cleanPlainText(pDescription).slice(0, 140) : undefined,
          regular_price: pRegPrice ? Number(pRegPrice) : null,
          sale_price: pSalePrice ? Number(pSalePrice) : null,
          stock_qty: pStock ? Number(pStock) : null,
          in_stock: true,
          published: true,
          gallery_images: pGallery,
          tags: pCategory ? [pCategory] : [],
          upsell_ids: pUpsellIds,
          cross_sell_ids: pCrossSellIds,
          variations: pVariants.map((v) => ({
            name: v.name,
            sku: v.sku || undefined,
            regular_price: v.regularPrice ? Number(v.regularPrice) : null,
            sale_price: v.salePrice ? Number(v.salePrice) : null,
            stock_qty: v.stockQty ? Number(v.stockQty) : null,
            image_url: v.imageUrl || pGallery[0] || null,
            in_stock: v.inStock,
            published: v.published,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save product");
      setBannerMsg(`Product "${cleanPlainText(data.product?.name)}" created in Supabase!`);
      setPName("");
      setPSku("");
      setPDescription("");
      setPRegPrice("");
      setPSalePrice("");
      setPGallery([]);
      setPUpsellIds([]);
      setPCrossSellIds([]);
      setPVariants([]);
      await loadProducts();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save product.");
    } finally {
      setSavingProduct(false);
    }
  };

  const openEditModal = (prod: ProductRecord): void => {
    setEditingProduct(prod);
    setEditName(cleanPlainText(prod.name));
    setEditRegPrice(prod.regular_price !== null ? String(prod.regular_price) : "");
    setEditSalePrice(prod.sale_price !== null ? String(prod.sale_price) : "");
    const effective = getEffectiveStockQty(prod);
    setEditStock(effective !== null ? String(effective) : "");
    setEditDesc(cleanPlainText(prod.description || prod.short_description || ""));
    setEditCategory(prod.tags?.[0] || "");

    const imgs = prod.gallery_images?.length
      ? [...prod.gallery_images]
      : prod.primary_image
        ? [prod.primary_image]
        : [];
    if (prod.primary_image && imgs.includes(prod.primary_image)) {
      const ordered = [
        prod.primary_image,
        ...imgs.filter((u) => u !== prod.primary_image),
      ];
      setEditGallery(ordered);
    } else {
      setEditGallery(imgs);
    }

    setEditUpsellIds(prod.meta?.upsell_ids || []);
    setEditCrossSellIds(prod.meta?.cross_sell_ids || []);
    setEditDeletedVariantIds([]);

    setEditVariantsList(
      (prod.variations || []).map((v) => ({
        tempId: `var-${v.id}`,
        id: v.id,
        name: extractVariantLabel(v.name, prod.name),
        sku: v.sku || "",
        regularPrice: v.regular_price !== null ? String(v.regular_price) : "",
        salePrice: v.sale_price !== null ? String(v.sale_price) : "",
        stockQty: v.stock_qty !== null ? String(v.stock_qty) : "",
        imageUrl: v.image_url || "",
        inStock: v.in_stock ?? true,
        published: v.published ?? true,
      }))
    );

    setEditNewVarName("");
    setEditNewVarPrice("");
    setEditNewVarSalePrice("");
    setEditNewVarStock("5");
    setEditNewVarImage("");
  };

  const handleRemoveEditVariant = (idx: number): void => {
    const target = editVariantsList[idx];
    if (!target) return;
    if (typeof target.id === "number") {
      setEditDeletedVariantIds((prev) =>
        prev.includes(target.id!) ? prev : [...prev, target.id!]
      );
    }
    setEditVariantsList((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveEditModal = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingEdit(true);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const hasAnyVariants =
        editVariantsList.length > 0 || Boolean(editNewVarName.trim());
      const variantTotal =
        editVariantsList.reduce(
          (sum, v) => sum + (v.stockQty !== "" ? Number(v.stockQty) : 0),
          0
        ) +
        (editNewVarName.trim()
          ? editNewVarStock !== ""
            ? Number(editNewVarStock)
            : 5
          : 0);

      const parsedStock = hasAnyVariants
        ? variantTotal
        : editStock !== ""
          ? Number(editStock)
          : null;

      const res = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProduct.id,
          name: editName,
          regular_price: editRegPrice !== "" ? Number(editRegPrice) : null,
          sale_price: editSalePrice !== "" ? Number(editSalePrice) : null,
          stock_qty: parsedStock,
          in_stock: parsedStock !== null ? parsedStock > 0 : editingProduct.in_stock,
          description: editDesc,
          tags: editCategory ? [editCategory] : [],
          gallery_images: editGallery,
          primary_image: editGallery[0] || null,
          upsell_ids: editUpsellIds,
          cross_sell_ids: editCrossSellIds,
          deletedVariationIds: editDeletedVariantIds,
          updatedVariations: editVariantsList
            .filter((v): v is DraftVariantRow & { id: number } => typeof v.id === "number")
            .map((v) => ({
              id: v.id,
              name: v.name,
              sku: v.sku || undefined,
              regular_price: v.regularPrice !== "" ? Number(v.regularPrice) : null,
              sale_price: v.salePrice !== "" ? Number(v.salePrice) : null,
              stock_qty: v.stockQty !== "" ? Number(v.stockQty) : null,
              image_url: v.imageUrl || null,
              in_stock: v.inStock,
              published: v.published,
            })),
          newVariation: editNewVarName.trim()
            ? {
                name: editNewVarName.trim(),
                regular_price: editNewVarPrice
                  ? Number(editNewVarPrice)
                  : editRegPrice
                    ? Number(editRegPrice)
                    : null,
                sale_price: editNewVarSalePrice ? Number(editNewVarSalePrice) : null,
                stock_qty: editNewVarStock ? Number(editNewVarStock) : 5,
                image_url: editNewVarImage || editGallery[0] || null,
                in_stock: true,
                published: true,
              }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save changes");
      setBannerMsg(`Saved changes for "${cleanPlainText(editName)}".`);
      setEditingProduct(null);
      setEditDeletedVariantIds([]);
      await loadProducts();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save changes.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleQuickProductPatch = async (
    prod: ProductRecord,
    patch: Partial<{
      regular_price: number | null;
      sale_price: number | null;
      stock_qty: number | null;
      in_stock: boolean;
      published: boolean;
    }>
  ): Promise<void> => {
    setBannerMsg(null);
    setErrorMsg(null);
    const res = await fetch("/api/admin/products", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: prod.id, ...patch }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error || "Failed to update product");
      return;
    }
    setBannerMsg(`Updated "${cleanPlainText(prod.name)}".`);
    await loadProducts();
  };

  const handleDeleteProduct = async (prod: ProductRecord): Promise<void> => {
    if (!window.confirm(`Delete "${cleanPlainText(prod.name)}" permanently?`)) return;
    setBannerMsg(null);
    setErrorMsg(null);
    const res = await fetch(`/api/admin/products?id=${prod.id}`, { method: "DELETE" });
    if (res.ok) {
      setSelectedProductIds((prev) => prev.filter((id) => id !== prod.id));
      setBannerMsg(`Deleted "${cleanPlainText(prod.name)}".`);
      await loadProducts();
    } else {
      const data = await res.json().catch(() => ({}));
      setErrorMsg(data.error || "Failed to delete product.");
    }
  };

  const handleBulkDeleteProducts = async (): Promise<void> => {
    if (selectedProductIds.length === 0) return;
    const count = selectedProductIds.length;
    if (!window.confirm(`Delete ${count} selected product(s) permanently?`)) return;

    setBulkDeletingProducts(true);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/products", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedProductIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Bulk delete failed.");
      setSelectedProductIds([]);
      setBannerMsg(`Deleted ${data.deletedCount ?? count} product(s).`);
      await loadProducts();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Bulk delete failed.");
    } finally {
      setBulkDeletingProducts(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (productFilter === "low_stock" && !isLowStockProduct(p)) {
        return false;
      }
      if (productFilter === "hidden" && p.published) {
        return false;
      }
      if (!q) return true;
      return (
        cleanPlainText(p.name).toLowerCase().includes(q) ||
        String(p.sku || "").toLowerCase().includes(q)
      );
    });
  }, [products, productSearch, productFilter]);

  const totalProductPages = Math.max(
    1,
    Math.ceil(filteredProducts.length / productPageSize)
  );
  const safeProductPage = Math.min(productPage, totalProductPages);
  const paginatedProducts = useMemo(() => {
    const start = (safeProductPage - 1) * productPageSize;
    return filteredProducts.slice(start, start + productPageSize);
  }, [filteredProducts, safeProductPage, productPageSize]);

  const allPageProductsSelected =
    paginatedProducts.length > 0 &&
    paginatedProducts.every((p) => selectedProductIds.includes(p.id));

  const toggleSelectAllPageProducts = (): void => {
    if (allPageProductsSelected) {
      const pageSet = new Set(paginatedProducts.map((p) => p.id));
      setSelectedProductIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      const merged = new Set([
        ...selectedProductIds,
        ...paginatedProducts.map((p) => p.id),
      ]);
      setSelectedProductIds(Array.from(merged));
    }
  };

  const handleCsvFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setErrorMsg(null);
    setImportResult(null);
    setCsvText(await file.text());
  };

  const handleDownloadSampleCsv = (): void => {
    const blob = new Blob([SAMPLE_CSV], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "shophope-sample-catalog.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setErrorMsg(null);
    setImportResult(null);
    if (!csvText.trim()) {
      setErrorMsg("Please select a .csv file first.");
      return;
    }
    setImporting(true);
    try {
      const res = await fetch("/api/admin/import-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");
      setImportResult(data as ImportResult);
      await loadProducts();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "CSV import failed.");
    } finally {
      setImporting(false);
    }
  };

  const handleGalleryDrop = async (e: DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      const urls = await uploadGalleryFiles(e.dataTransfer.files);
      setPGallery((prev) => [...prev, ...urls]);
    }
  };

  const handleCopyRowUrl = async (row: BulkUploadMappingRow): Promise<void> => {
    if (!row.r2Url) return;
    try {
      await navigator.clipboard.writeText(row.r2Url);
      setCopiedRowId(row.id);
      setTimeout(() => setCopiedRowId((prev) => (prev === row.id ? null : prev)), 1800);
    } catch {
      setCopiedRowId(null);
    }
  };

  const ratioText = useMemo(() => {
    const total = stats.deliveredCount + stats.cancelledCount;
    if (total === 0) return "0% / 0%";
    const delPct = Math.round((stats.deliveredCount / total) * 100);
    const canPct = 100 - delPct;
    return `${delPct}% Del / ${canPct}% Can`;
  }, [stats]);

  if (!authChecked) {
    return <div className="min-h-screen bg-[#f8f9fa] p-8 text-center text-sm">Checking session...</div>;
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          autoComplete="on"
          className="w-full max-w-md bg-white border border-[#e9ecef] rounded-2xl p-6 shadow-xs space-y-4"
        >
          <p className="text-xs font-bold uppercase tracking-wider text-[#e91e63]">
            Shop &amp; Hope Admin
          </p>
          <h1 className="text-2xl font-bold text-[#212529]">Admin Sign In</h1>
          <p className="text-xs text-[#6c757d]">
            Browser password manager friendly · Secured with HttpOnly cookie session.
          </p>
          <div>
            <label htmlFor="admin-email" className="block text-xs font-bold text-[#212529] mb-1">
              Email or Username
            </label>
            <input
              id="admin-email"
              name="username"
              type="email"
              autoComplete="username"
              value={loginIdentifier}
              onChange={(e) => setLoginIdentifier(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl border border-[#dee2e6] text-sm"
            />
          </div>
          <div>
            <label htmlFor="admin-password" className="block text-xs font-bold text-[#212529] mb-1">
              Password
            </label>
            <input
              id="admin-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="Enter admin password"
              className="w-full h-11 px-3.5 rounded-xl border border-[#dee2e6] text-sm"
            />
          </div>
          {authError && <p className="text-xs text-[#dc3545]">{authError}</p>}
          <button
            type="submit"
            disabled={loggingIn}
            className="w-full h-11 rounded-xl bg-[#e91e63] hover:bg-[#c2185b] text-white text-xs font-bold uppercase tracking-wider"
          >
            {loggingIn ? "Signing in..." : "Login to Admin"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8f9fa] py-6 sm:py-10">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
        {/* Header */}
        <div className="bg-white rounded-2xl border border-[#e9ecef] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#e91e63]">
              Shop &amp; Hope Operations Console ({adminEmail})
            </p>
            <h1 className="text-2xl font-bold text-[#212529]">Orders, Courier &amp; Catalog Admin</h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("orders")}
              className={`h-10 px-4 rounded-xl text-xs font-bold uppercase ${
                activeTab === "orders" ? "bg-[#e91e63] text-white" : "bg-[#f1f3f5] text-[#212529]"
              }`}
            >
              Orders &amp; Courier
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("products")}
              className={`h-10 px-4 rounded-xl text-xs font-bold uppercase ${
                activeTab === "products" ? "bg-[#e91e63] text-white" : "bg-[#f1f3f5] text-[#212529]"
              }`}
            >
              Products &amp; Variants
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("csv")}
              className={`h-10 px-4 rounded-xl text-xs font-bold uppercase ${
                activeTab === "csv" ? "bg-[#e91e63] text-white" : "bg-[#f1f3f5] text-[#212529]"
              }`}
            >
              CSV &amp; R2 Media
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="h-10 px-4 rounded-xl border border-[#dee2e6] text-xs font-bold uppercase text-[#495057]"
            >
              Logout
            </button>
          </div>
        </div>

        {/* Low Stock Alert Banner */}
        {lowStockProducts.length > 0 && (
          <div className="p-4 rounded-2xl bg-[#fff5f5] border border-[#feb2b2] flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs sm:text-sm text-[#c53030]">
              <strong className="font-extrabold">Low Stock Alert:</strong>{" "}
              {lowStockProducts.length} product(s)/variant(s) have stock ≤ 2.
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveTab("products");
                setProductFilter("low_stock");
                setProductPage(1);
              }}
              className="h-9 px-4 rounded-xl bg-[#c53030] text-white text-xs font-bold uppercase"
            >
              Filter Low Stock ({lowStockProducts.length})
            </button>
          </div>
        )}

        {/* 4 Overview Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#e9ecef] rounded-2xl p-4">
            <p className="text-xs font-semibold text-[#6c757d]">Today&apos;s Orders</p>
            <p className="mt-1 text-2xl font-extrabold text-[#212529]">{stats.todayOrders}</p>
          </div>
          <div className="bg-white border border-[#e9ecef] rounded-2xl p-4">
            <p className="text-xs font-semibold text-[#6c757d]">Pending / Processing</p>
            <p className="mt-1 text-2xl font-extrabold text-[#e91e63]">{stats.pendingProcessing}</p>
          </div>
          <div className="bg-white border border-[#e9ecef] rounded-2xl p-4">
            <p className="text-xs font-semibold text-[#6c757d]">Today&apos;s Revenue (KD)</p>
            <p className="mt-1 text-2xl font-extrabold text-[#212529]">
              KD {stats.todayRevenueKd.toFixed(3)}
            </p>
          </div>
          <div className="bg-white border border-[#e9ecef] rounded-2xl p-4">
            <p className="text-xs font-semibold text-[#6c757d]">Delivered vs Cancelled</p>
            <p className="mt-1 text-lg font-extrabold text-[#198754]">{ratioText}</p>
          </div>
        </div>

        {bannerMsg && (
          <div className="p-3.5 rounded-xl bg-[#f0fff4] border border-[#9ae6b4] text-sm text-[#22543d]">
            {bannerMsg}
          </div>
        )}
        {errorMsg && (
          <div role="alert" className="p-3.5 rounded-xl bg-[#fff5f5] border border-[#feb2b2] text-sm text-[#c53030]">
            {errorMsg}
          </div>
        )}

        {/* TAB 1: ORDERS & COURIER */}
        {activeTab === "orders" && (
          <div className="space-y-5">
            <div className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-[#212529] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                    />
                    <span>Select All ({filteredOrders.length})</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowManualForm((v) => !v)}
                    className="h-10 px-4 rounded-xl bg-[#e91e63] text-white text-xs font-bold uppercase"
                  >
                    {showManualForm ? "Close Manual Order" : "+ Create Manual Order"}
                  </button>
                  <button
                    type="button"
                    disabled={selectedOrderIds.length === 0}
                    onClick={() =>
                      triggerPrintLabels(orders.filter((o) => selectedOrderIds.includes(o.id)))
                    }
                    className="h-10 px-4 rounded-xl bg-[#212529] disabled:opacity-40 text-white text-xs font-bold uppercase"
                  >
                    Bulk Print Labels ({selectedOrderIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={exportDriverManifestCsv}
                    className="h-10 px-4 rounded-xl border border-[#dee2e6] text-xs font-bold uppercase text-[#212529]"
                  >
                    Driver Manifest CSV
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void loadOrders()}
                  className="h-10 px-4 rounded-xl bg-[#f1f3f5] text-xs font-bold uppercase"
                >
                  {loadingOrders ? "Refreshing..." : "Refresh Orders"}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#f1f5f9]">
                <input
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Search by Order #, Name, or Phone..."
                  className="h-10 px-3.5 rounded-xl border border-[#dee2e6] text-xs w-full sm:w-72"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { key: "all", label: "All" },
                    { key: "processing", label: "Processing" },
                    { key: "out-for-delivery", label: "Out for Delivery" },
                    { key: "completed", label: "Delivered" },
                    { key: "cancelled", label: "Cancelled" },
                  ].map((st) => (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() => setOrderStatusFilter(st.key)}
                      className={`h-8 px-3 rounded-lg text-xs font-bold ${
                        orderStatusFilter === st.key
                          ? "bg-[#212529] text-white"
                          : "bg-[#f8f9fa] text-[#495057] border border-[#e9ecef]"
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {showManualForm && (
              <form
                onSubmit={handleCreateManualOrder}
                className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-4"
              >
                <h2 className="text-base font-bold text-[#212529]">
                  Create Manual Order (WhatsApp / Instagram)
                </h2>
                <div className="grid sm:grid-cols-3 gap-3">
                  <input
                    required
                    placeholder="Customer Name"
                    value={mName}
                    onChange={(e) => setMName(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    required
                    placeholder="+965 5XXX XXXX"
                    value={mPhone}
                    onChange={(e) => setMPhone(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    placeholder="Email (optional)"
                    value={mEmail}
                    onChange={(e) => setMEmail(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    placeholder="Governorate"
                    value={mGov}
                    onChange={(e) => setMGov(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    placeholder="Area"
                    value={mArea}
                    onChange={(e) => setMArea(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    placeholder="Block / Street / House"
                    value={`${mBlock} ${mStreet} ${mBuilding}`.trim()}
                    onChange={(e) => {
                      const parts = e.target.value.split(" ");
                      setMBlock(parts[0] || "");
                      setMStreet(parts[1] || "");
                      setMBuilding(parts.slice(2).join(" ") || "");
                    }}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div className="grid sm:grid-cols-4 gap-3">
                  <input
                    required
                    placeholder="Item Name"
                    value={mItemName}
                    onChange={(e) => setMItemName(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm sm:col-span-2"
                  />
                  <input
                    type="number"
                    min={1}
                    placeholder="Qty"
                    value={mItemQty}
                    onChange={(e) => setMItemQty(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Price (KD)"
                    value={mItemPrice}
                    onChange={(e) => setMItemPrice(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Discount (KD)"
                    value={mDiscount}
                    onChange={(e) => setMDiscount(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                  <input
                    placeholder="Order notes"
                    value={mNotes}
                    onChange={(e) => setMNotes(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#495057]">
                  <input
                    type="checkbox"
                    checked={mSendEmail}
                    onChange={(e) => setMSendEmail(e.target.checked)}
                  />
                  Send order confirmation email to customer
                </label>
                <button
                  type="submit"
                  disabled={creatingManual}
                  className="h-10 px-5 rounded-xl bg-[#212529] text-white text-xs font-bold uppercase"
                >
                  {creatingManual ? "Saving Order..." : "Save Manual Order"}
                </button>
              </form>
            )}

            <div className="space-y-4">
              {filteredOrders.map((ord) => {
                const checked = selectedOrderIds.includes(ord.id);
                const isRepeatCustomer =
                  (phoneOrderCounts.get(phoneDigits(ord.customer_phone)) || 0) > 1;
                return (
                  <div
                    key={ord.id}
                    className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedOrderIds((prev) =>
                              e.target.checked ? [...prev, ord.id] : prev.filter((x) => x !== ord.id)
                            )
                          }
                        />
                        <span className="font-mono font-bold text-sm text-[#212529]">
                          #{ord.order_number}
                        </span>
                        <span className="text-sm font-semibold text-[#495057]">
                          {cleanPlainText(ord.customer_name)} ({ord.customer_phone})
                        </span>
                        {isRepeatCustomer && (
                          <span className="px-2.5 py-0.5 rounded-full bg-[#e8f5ee] text-[#198754] text-[11px] font-bold">
                            Repeat Customer
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-extrabold text-[#e91e63]">
                          KD {moneyNum(ord.total).toFixed(3)}
                        </span>
                        <button
                          type="button"
                          onClick={() => triggerPrintLabels([ord])}
                          className="h-9 px-3 rounded-lg bg-[#212529] text-white text-xs font-bold"
                        >
                          Print Label
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteOrder(ord)}
                          className="h-9 px-3 rounded-lg bg-[#fff5f5] text-[#c53030] text-xs font-bold"
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    <p className="text-xs text-[#6c757d]">
                      {ord.shipping_address?.state} — {ord.shipping_address?.city} ·{" "}
                      {ord.shipping_address?.address_1}
                    </p>

                    {(ord.items || []).length > 0 && (
                      <div className="bg-[#f8f9fa] rounded-xl p-3 text-xs space-y-1">
                        <p className="font-bold text-[#212529]">Ordered Items:</p>
                        {(ord.items || []).map((item, idx) => (
                          <div key={idx} className="flex justify-between gap-2 text-[#495057]">
                            <span className="wrap-break-word">
                              {cleanPlainText(item.name)} {item.sku ? `(${item.sku})` : ""} ×{" "}
                              {item.quantity}
                            </span>
                            <span className="font-semibold shrink-0">
                              KD {moneyNum(item.line_total).toFixed(3)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#f1f5f9]">
                      <a
                        href={buildWhatsAppLink(ord)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-9 px-3 rounded-lg bg-[#25D366] text-white text-xs font-bold inline-flex items-center"
                      >
                        Ask Location on WhatsApp
                      </a>
                      <input
                        placeholder="Google Maps / Location Pin URL"
                        value={pinDrafts[ord.id] ?? ""}
                        onChange={(e) =>
                          setPinDrafts((p) => ({ ...p, [ord.id]: e.target.value }))
                        }
                        className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs flex-1 min-w-50"
                      />
                      <select
                        value={statusDrafts[ord.id] ?? ord.status}
                        onChange={(e) =>
                          setStatusDrafts((s) => ({ ...s, [ord.id]: e.target.value }))
                        }
                        className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs font-semibold"
                      >
                        <option value="pending">pending</option>
                        <option value="processing">processing</option>
                        <option value="out-for-delivery">out-for-delivery</option>
                        <option value="completed">completed (Delivered)</option>
                        <option value="cancelled">cancelled</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleUpdateOrder(ord)}
                        className="h-9 px-4 rounded-lg bg-[#e91e63] text-white text-xs font-bold uppercase"
                      >
                        Save &amp; Notify
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 2: PRODUCTS, VARIANTS & UPSELL/CROSS-SELL */}
        {activeTab === "products" && (
          <div className="space-y-6">
            <form
              onSubmit={handleAddSingleProduct}
              className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-4"
            >
              <h2 className="text-lg font-bold text-[#212529]">
                Add Product + Per-Variant Pricing/Stock + Upsell/Cross-Sell
              </h2>
              <div className="grid sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Product Name
                  </label>
                  <input
                    required
                    placeholder="Product Name"
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    SKU
                  </label>
                  <input
                    placeholder="SKU (optional)"
                    value={pSku}
                    onChange={(e) => setPSku(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Stock Qty
                  </label>
                  <input
                    type="number"
                    placeholder="Stock Qty"
                    value={pStock}
                    onChange={(e) => setPStock(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Regular Price (KD)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Regular Price (KD)"
                    value={pRegPrice}
                    onChange={(e) => setPRegPrice(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Sale Price (KD)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Sale Price (KD)"
                    value={pSalePrice}
                    onChange={(e) => setPSalePrice(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Category
                  </label>
                  <select
                    value={pCategory}
                    onChange={(e) => setPCategory(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm bg-white"
                  >
                    <option value="Fashion & Apparel">Fashion &amp; Apparel</option>
                    <option value="Abayas & Modest Wear">Abayas &amp; Modest Wear</option>
                    <option value="Beauty & Fragrances">Beauty &amp; Fragrances</option>
                    <option value="Handbags & Accessories">Handbags &amp; Accessories</option>
                    <option value="Home & Lifestyle">Home &amp; Lifestyle</option>
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Product Description
                  </label>
                  <textarea
                    rows={3}
                    placeholder="Write fabric, size, or usage details..."
                    value={pDescription}
                    onChange={(e) => setPDescription(e.target.value)}
                    className="w-full p-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <VisualProductPicker
                  label="Upsell Products (Frequently Bought Together)"
                  candidates={products}
                  selectedIds={pUpsellIds}
                  onToggle={(id) =>
                    setPUpsellIds((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                />
                <VisualProductPicker
                  label="Cross-Sell Products (Complete the Look)"
                  candidates={products}
                  selectedIds={pCrossSellIds}
                  onToggle={(id) =>
                    setPCrossSellIds((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                />
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => void handleGalleryDrop(e)}
                className={`border-2 border-dashed rounded-xl p-4 text-center ${
                  dragActive ? "border-[#e91e63] bg-[#fff5f8]" : "border-[#dee2e6]"
                }`}
              >
                <p className="text-xs font-semibold text-[#495057]">
                  Drag &amp; drop 3-4 gallery images here or select files (auto-WebP to R2)
                </p>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={async (e) => {
                    if (e.target.files?.length) {
                      const urls = await uploadGalleryFiles(e.target.files);
                      setPGallery((prev) => [...prev, ...urls]);
                    }
                  }}
                  className="mt-2 text-xs"
                />
                {pGallery.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-3 justify-center">
                    {pGallery.map((url, idx) => (
                      <div key={idx} className="relative bg-white p-1.5 rounded-lg border">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`Gallery ${idx + 1}`}
                          className="w-16 h-16 object-cover rounded"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setPGallery((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#dc3545] text-white text-[10px] font-bold"
                        >
                          ×
                        </button>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setPGallery((prev) => [
                                url,
                                ...prev.filter((_, i) => i !== idx),
                              ])
                            }
                            className="mt-1 block w-full text-[10px] font-bold text-[#e91e63]"
                          >
                            Set Cover
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#f8f9fa] rounded-xl p-3 space-y-3">
                <p className="text-xs font-bold text-[#212529]">
                  Add Size / Color Variants (Each Variant has Price, Sale, Stock, Image &amp; Status)
                </p>
                <div className="grid sm:grid-cols-6 gap-2 items-end">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6c757d] mb-1">
                      Size / Color
                    </label>
                    <input
                      placeholder="e.g. Red - L"
                      value={vName}
                      onChange={(e) => setVName(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6c757d] mb-1">
                      Reg Price KD
                    </label>
                    <input
                      type="number"
                      step="0.001"
                      placeholder="Reg KD"
                      value={vRegPrice}
                      onChange={(e) => setVRegPrice(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6c757d] mb-1">
                      Sale Price KD
                    </label>
                    <input
                      type="number"
                      step="0.001"
                      placeholder="Sale KD"
                      value={vSalePrice}
                      onChange={(e) => setVSalePrice(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6c757d] mb-1">
                      Stock Qty
                    </label>
                    <input
                      type="number"
                      placeholder="Stock"
                      value={vStock}
                      onChange={(e) => setVStock(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6c757d] mb-1">
                      Variant Image URL
                    </label>
                    <input
                      placeholder="https://..."
                      value={vImage}
                      onChange={(e) => setVImage(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!vName.trim()) return;
                      setPVariants((prev) => [
                        ...prev,
                        {
                          tempId: `draft-${Date.now()}-${prev.length}`,
                          name: vName.trim(),
                          sku: vSku.trim(),
                          regularPrice: vRegPrice || pRegPrice,
                          salePrice: vSalePrice || pSalePrice,
                          stockQty: vStock || "5",
                          imageUrl: vImage.trim() || pGallery[0] || "",
                          inStock: true,
                          published: true,
                        },
                      ]);
                      setVName("");
                      setVSku("");
                      setVImage("");
                    }}
                    className="h-9 px-3 rounded-lg bg-[#212529] text-white text-xs font-bold"
                  >
                    + Add Variant
                  </button>
                </div>

                {pVariants.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {pVariants.map((v, i) => (
                      <div
                        key={v.tempId}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white border border-[#dee2e6] px-3 py-2 rounded-lg"
                      >
                        <span className="flex items-center gap-2">
                          {v.imageUrl && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={v.imageUrl}
                              alt={v.name}
                              className="w-7 h-7 rounded object-cover border"
                            />
                          )}
                          <strong>{v.name}</strong> · Reg KD {v.regularPrice || "0"} · Sale KD{" "}
                          {v.salePrice || "—"} · Stock {v.stockQty}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPVariants((prev) => prev.filter((_, idx) => idx !== i))}
                          className="text-[#c53030] font-bold"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={savingProduct || uploadingImg}
                className="h-11 px-6 rounded-xl bg-[#e91e63] text-white text-xs font-bold uppercase"
              >
                {savingProduct ? "Saving..." : "Publish Product"}
              </button>
            </form>

            {/* All Products with Default 10, Select Page, Bulk Delete & Variant Total Stock */}
            <div className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-lg font-bold text-[#212529]">
                    All Products ({loadingProducts ? "..." : filteredProducts.length}/{products.length})
                  </h2>
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-[#212529] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allPageProductsSelected}
                      onChange={toggleSelectAllPageProducts}
                      className="accent-[#e91e63]"
                    />
                    <span>Select Page ({paginatedProducts.length})</span>
                  </label>
                  <button
                    type="button"
                    disabled={selectedProductIds.length === 0 || bulkDeletingProducts}
                    onClick={() => void handleBulkDeleteProducts()}
                    className="h-9 px-3.5 rounded-lg bg-[#c53030] disabled:opacity-40 text-white text-xs font-bold uppercase whitespace-nowrap"
                  >
                    {bulkDeletingProducts
                      ? "Deleting..."
                      : `Delete Selected (${selectedProductIds.length})`}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={productSearch}
                    onChange={(e) => {
                      setProductSearch(e.target.value);
                      setProductPage(1);
                    }}
                    placeholder="Search name or SKU..."
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs"
                  />
                  <select
                    value={productFilter}
                    onChange={(e) => {
                      setProductFilter(e.target.value as "all" | "low_stock" | "hidden");
                      setProductPage(1);
                    }}
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs bg-white"
                  >
                    <option value="all">All Products</option>
                    <option value="low_stock">Low / Out of Stock (≤ 2)</option>
                    <option value="hidden">Hidden / Unpublished</option>
                  </select>
                  <select
                    value={productPageSize}
                    onChange={(e) => {
                      setProductPageSize(Number(e.target.value));
                      setProductPage(1);
                    }}
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs bg-white font-semibold"
                  >
                    <option value={10}>Show 10</option>
                    <option value={20}>Show 20</option>
                    <option value={30}>Show 30</option>
                    <option value={50}>Show 50</option>
                    <option value={100}>Show 100</option>
                    <option value={1000}>Show All</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadProducts()}
                    className="h-9 px-3 rounded-lg bg-[#f1f3f5] text-xs font-bold"
                  >
                    Refresh
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#e9ecef]">
                {paginatedProducts.map((prod) => {
                  const isSelected = selectedProductIds.includes(prod.id);
                  return (
                    <div
                      key={prod.id}
                      className={`py-3 flex items-center justify-between gap-4 ${
                        isSelected ? "bg-[#fff5f8] -mx-2 px-2 rounded-lg" : ""
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) =>
                            setSelectedProductIds((prev) =>
                              e.target.checked
                                ? [...prev, prod.id]
                                : prev.filter((x) => x !== prod.id)
                            )
                          }
                          className="accent-[#e91e63] shrink-0"
                        />
                        {prod.primary_image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={prod.primary_image}
                            alt={cleanPlainText(prod.name)}
                            className="w-12 h-12 rounded-lg object-cover border shrink-0"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-lg bg-[#f1f3f5] shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#212529] truncate">
                            {cleanPlainText(prod.name)}
                          </p>
                          <p className="text-xs text-[#6c757d] truncate">
                            SKU: {prod.sku} · Reg: KD {moneyNum(prod.regular_price).toFixed(3)} · Sale:{" "}
                            {prod.sale_price ? `KD ${moneyNum(prod.sale_price).toFixed(3)}` : "—"} ·
                            Stock: {getDisplayStock(prod)} · Variants: {prod.variations?.length || 0}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditModal(prod)}
                          className="h-8 px-3 rounded-lg bg-[#212529] text-white text-xs font-bold whitespace-nowrap shrink-0"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleQuickProductPatch(prod, { published: !prod.published })
                          }
                          className={`h-8 px-3 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 ${
                            prod.published
                              ? "bg-[#e8f5ee] text-[#198754]"
                              : "bg-[#f8d7da] text-[#842029]"
                          }`}
                        >
                          {prod.published ? "Published" : "Hidden"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleQuickProductPatch(prod, { in_stock: !prod.in_stock })
                          }
                          className="h-8 px-3 rounded-lg border border-[#dee2e6] text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          {prod.in_stock ? "In Stock" : "Out of Stock"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProduct(prod)}
                          className="h-8 px-3 rounded-lg bg-[#fff5f5] text-[#c53030] text-xs font-bold whitespace-nowrap shrink-0"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {totalProductPages > 1 && (
                <div className="flex items-center justify-between pt-3 border-t border-[#e9ecef] text-xs">
                  <span className="text-[#6c757d]">
                    Page <strong>{safeProductPage}</strong> of{" "}
                    <strong>{totalProductPages}</strong>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeProductPage <= 1}
                      onClick={() => setProductPage((p) => Math.max(1, p - 1))}
                      className="h-8 px-3 rounded-lg border border-[#dee2e6] font-bold disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={safeProductPage >= totalProductPages}
                      onClick={() =>
                        setProductPage((p) => Math.min(totalProductPages, p + 1))
                      }
                      className="h-8 px-3 rounded-lg border border-[#dee2e6] font-bold disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: BULK CSV & BULK R2 MEDIA HUB */}
        {activeTab === "csv" && (
          <div className="space-y-6">
            <form
              onSubmit={handleImportSubmit}
              className="bg-white rounded-2xl border border-[#e9ecef] p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e9ecef] pb-3">
                <h2 className="text-lg font-bold text-[#212529]">Bulk CSV Product Importer</h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadSampleCsv}
                    className="h-9 px-3.5 rounded-xl border border-[#dee2e6] bg-[#f8f9fa] hover:bg-[#e9ecef] text-xs font-bold text-[#212529]"
                  >
                    Download Sample CSV
                  </button>
                  {fileName && (
                    <span className="text-xs font-semibold text-[#c2185b] bg-[#fce4ec] px-3 py-1 rounded-full">
                      {fileName}
                    </span>
                  )}
                </div>
              </div>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvFileChange}
                className="block w-full text-sm text-[#495057] file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:uppercase file:bg-[#212529] file:text-white hover:file:bg-[#e91e63] cursor-pointer"
              />
              <button
                type="submit"
                disabled={importing}
                className="h-11 px-6 rounded-xl bg-[#e91e63] hover:bg-[#c2185b] disabled:opacity-50 text-white text-xs font-bold uppercase tracking-wider"
              >
                {importing ? "Importing to Supabase..." : "Import CSV to Supabase"}
              </button>
              {importResult && (
                <div className="p-4 rounded-xl bg-[#f0fff4] border border-[#9ae6b4] text-sm text-[#22543d] space-y-1">
                  <p className="font-bold">Import completed successfully!</p>
                  <p>Total CSV rows processed: {importResult.totalRowsParsed}</p>
                  <p>Categories synced: {importResult.categoriesSynced}</p>
                  <p>Parent/Simple products upserted: {importResult.productsImported}</p>
                  <p>Variations upserted: {importResult.variationsImported}</p>
                </div>
              )}
            </form>

            <div className="bg-white rounded-2xl border border-[#e9ecef] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e9ecef] pb-3">
                <div>
                  <h2 className="text-lg font-bold text-[#212529]">
                    Bulk Multi-Image / Folder / .ZIP → WebP + Cloudflare R2 Uploader
                  </h2>
                  <p className="text-xs text-[#6c757d] mt-0.5">
                    Select 50–100 JPG/PNG files, an entire folder, or a Canva .zip archive. Every image auto-compresses to WebP on R2.
                  </p>
                </div>
                {bulkRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBulkRows([])}
                    className="h-8 px-3 rounded-lg border border-[#dee2e6] text-xs font-bold text-[#6c757d]"
                  >
                    Clear List ({bulkRows.length})
                  </button>
                )}
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setBulkDragActive(true);
                }}
                onDragLeave={() => setBulkDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setBulkDragActive(false);
                  if (e.dataTransfer.files?.length) {
                    void handleBulkMediaInput(e.dataTransfer.files);
                  }
                }}
                className={`border-2 border-dashed rounded-2xl p-6 text-center transition-colors ${
                  bulkDragActive
                    ? "border-[#e91e63] bg-[#fff5f8]"
                    : "border-[#dee2e6] bg-[#f8f9fa]"
                }`}
              >
                <p className="text-sm font-bold text-[#212529]">
                  Drag &amp; drop multiple JPG/PNG images or a Canva .zip file here
                </p>
                <p className="text-xs text-[#6c757d] mt-1">
                  Tip: Name files after your Product SKU (e.g. <code className="text-[#c2185b]">SH-ABAYA-01.png</code>) for 1-click Auto-Match.
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                  <label className="h-10 px-4 rounded-xl bg-[#212529] hover:bg-[#e91e63] text-white text-xs font-bold uppercase inline-flex items-center cursor-pointer transition-colors">
                    <span>Select Files / .ZIP</span>
                    <input
                      type="file"
                      accept="image/*,.zip,application/zip,application/x-zip-compressed"
                      multiple
                      disabled={uploadingImg}
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void handleBulkMediaInput(e.target.files);
                          e.target.value = "";
                        }
                      }}
                      className="hidden"
                    />
                  </label>

                  <label className="h-10 px-4 rounded-xl border border-[#212529] bg-white hover:bg-[#f1f3f5] text-[#212529] text-xs font-bold uppercase inline-flex items-center cursor-pointer transition-colors">
                    <span>Select Entire Folder</span>
                    <input
                      type="file"
                      multiple
                      disabled={uploadingImg}
                      // @ts-expect-error webkitdirectory is supported by Chromium/Edge/Firefox
                      webkitdirectory="true"
                      directory="true"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void handleBulkMediaInput(e.target.files);
                          e.target.value = "";
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                </div>

                {uploadingImg && bulkProgress && (
                  <div className="mt-4 max-w-md mx-auto space-y-1.5">
                    <div className="flex justify-between text-xs font-bold text-[#e91e63]">
                      <span>Compressing to WebP &amp; uploading to R2...</span>
                      <span>
                        {bulkProgress.done} / {bulkProgress.total}
                      </span>
                    </div>
                    <div className="w-full h-2 bg-[#e9ecef] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#e91e63] transition-all duration-200"
                        style={{
                          width: `${Math.round((bulkProgress.done / bulkProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {bulkRows.length > 0 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-[#f8f9fa] border border-[#dee2e6] rounded-xl p-3.5">
                    <p className="text-xs font-bold text-[#212529]">
                      Uploaded Ready: {bulkRows.filter((r) => r.status === "uploaded").length} /{" "}
                      {bulkRows.length}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleDownloadMappingCsv}
                        className="h-9 px-4 rounded-xl bg-[#212529] hover:bg-[#343a40] text-white text-xs font-bold uppercase"
                      >
                        Download URL Mapping CSV
                      </button>
                      <button
                        type="button"
                        disabled={autoMatching}
                        onClick={() => void handleAutoMatchSkuToCatalog()}
                        className="h-9 px-4 rounded-xl bg-[#e91e63] hover:bg-[#c2185b] disabled:opacity-50 text-white text-xs font-bold uppercase"
                      >
                        {autoMatching ? "Matching SKUs..." : "Auto-Match SKU to Products"}
                      </button>
                    </div>
                  </div>

                  <div className="border border-[#e9ecef] rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#f8f9fa] border-b border-[#e9ecef] text-[10px] font-bold uppercase text-[#6c757d]">
                          <th className="py-2.5 px-3">Preview</th>
                          <th className="py-2.5 px-3">Original Filename</th>
                          <th className="py-2.5 px-3">Cloudflare R2 WebP URL</th>
                          <th className="py-2.5 px-3">Catalog Match</th>
                          <th className="py-2.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e9ecef]">
                        {bulkRows.map((row) => (
                          <tr key={row.id} className="hover:bg-[#f8f9fa]">
                            <td className="py-2 px-3">
                              {row.r2Url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={row.r2Url}
                                  alt={row.originalFilename}
                                  className="w-10 h-10 rounded object-cover border border-[#dee2e6]"
                                />
                              ) : (
                                <div className="w-10 h-10 rounded bg-[#fff5f5] border border-[#feb2b2] flex items-center justify-center text-[10px] font-bold text-[#c53030]">
                                  ERR
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-3 font-semibold text-[#212529]">
                              {row.originalFilename}
                            </td>
                            <td className="py-2 px-3 font-mono text-[#c2185b] break-all max-w-md">
                              {row.status === "uploaded" ? (
                                row.r2Url
                              ) : (
                                <span className="text-[#c53030] font-sans">
                                  {row.error || "Upload failed"}
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3">
                              {row.matchedProduct ? (
                                <span className="px-2 py-0.5 rounded-full bg-[#e8f5ee] text-[#198754] font-bold">
                                  {row.matchedProduct}
                                </span>
                              ) : (
                                <span className="text-[#6c757d]">—</span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right">
                              {row.r2Url && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyRowUrl(row)}
                                  className="h-7 px-2.5 rounded-lg bg-[#212529] text-white text-[11px] font-bold whitespace-nowrap"
                                >
                                  {copiedRowId === row.id ? "Copied!" : "Copy URL"}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* FULL PRODUCT EDIT MODAL */}
        {editingProduct && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
            <form
              onSubmit={handleSaveEditModal}
              className="w-full max-w-5xl bg-white rounded-2xl p-6 space-y-4 shadow-xl my-8 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-[#e9ecef] pb-3">
                <h2 className="text-lg font-bold text-[#212529]">
                  Edit Product: {cleanPlainText(editingProduct.name)}
                </h2>
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="text-xs font-bold text-[#6c757d]"
                >
                  Close ✕
                </button>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Product Name
                  </label>
                  <input
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Regular Price (KD)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    value={editRegPrice}
                    onChange={(e) => setEditRegPrice(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Sale Price (KD)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    value={editSalePrice}
                    onChange={(e) => setEditSalePrice(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Stock Qty {editVariantsList.length > 0 ? "(Auto-sum from variants)" : ""}
                  </label>
                  <input
                    type="number"
                    value={
                      editVariantsList.length > 0
                        ? String(
                            editVariantsList.reduce(
                              (sum, v) => sum + (v.stockQty !== "" ? Number(v.stockQty) : 0),
                              0
                            )
                          )
                        : editStock
                    }
                    readOnly={editVariantsList.length > 0}
                    onChange={(e) => setEditStock(e.target.value)}
                    className={`w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm ${
                      editVariantsList.length > 0 ? "bg-[#f8f9fa] text-[#6c757d]" : ""
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Category
                  </label>
                  <input
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                    Description
                  </label>
                  <textarea
                    rows={3}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    className="w-full p-3 rounded-lg border border-[#dee2e6] text-sm"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <VisualProductPicker
                  label="Upsell Products"
                  candidates={products.filter((p) => p.id !== editingProduct.id)}
                  selectedIds={editUpsellIds}
                  onToggle={(id) =>
                    setEditUpsellIds((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                />
                <VisualProductPicker
                  label="Cross-Sell Products"
                  candidates={products.filter((p) => p.id !== editingProduct.id)}
                  selectedIds={editCrossSellIds}
                  onToggle={(id) =>
                    setEditCrossSellIds((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase text-[#495057] mb-1">
                  Gallery Images (First image is Main Cover)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={async (e) => {
                    if (e.target.files?.length) {
                      const urls = await uploadGalleryFiles(e.target.files);
                      setEditGallery((prev) => [...prev, ...urls]);
                    }
                  }}
                  className="text-xs mb-2"
                />
                <div className="flex flex-wrap gap-3">
                  {editGallery.map((url, idx) => (
                    <div key={idx} className="relative bg-[#f8f9fa] p-1.5 rounded-lg border">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={url} alt="" className="w-16 h-16 rounded object-cover" />
                      <button
                        type="button"
                        onClick={() => setEditGallery((prev) => prev.filter((_, i) => i !== idx))}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#dc3545] text-white text-[10px]"
                      >
                        ×
                      </button>
                      <div className="mt-1 text-center">
                        {idx === 0 ? (
                          <span className="text-[10px] font-bold text-[#198754]">Main Cover</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setEditGallery((prev) => [
                                url,
                                ...prev.filter((_, i) => i !== idx),
                              ])
                            }
                            className="text-[10px] font-bold text-[#e91e63]"
                          >
                            Set Cover
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-[#f8f9fa] rounded-xl p-3 space-y-2.5 overflow-x-auto">
                <p className="text-xs font-bold text-[#212529]">
                  Variants ({editVariantsList.length})
                </p>

                <div className="min-w-[890px] grid grid-cols-[2fr_85px_85px_75px_1.8fr_auto] gap-2 px-2.5 text-[10px] font-bold uppercase text-[#6c757d]">
                  <span>VARIANT / COLOR</span>
                  <span>REG KD</span>
                  <span>SALE KD</span>
                  <span>STOCK</span>
                  <span>IMAGE (THUMB + URL)</span>
                  <span>STATUS / ACTION</span>
                </div>

                {editVariantsList.map((ev, idx) => (
                  <div
                    key={ev.tempId}
                    className="min-w-[890px] bg-white border border-[#dee2e6] rounded-lg p-2.5 grid grid-cols-[2fr_85px_85px_75px_1.8fr_auto] gap-2 items-center text-xs"
                  >
                    <input
                      aria-label="Variant color or size"
                      value={ev.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditVariantsList((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, name: val } : row))
                        );
                      }}
                      className="h-8 px-2.5 rounded border border-[#dee2e6] font-semibold min-w-[180px]"
                    />
                    <input
                      type="number"
                      step="0.001"
                      aria-label="Regular Price KD"
                      placeholder="Reg KD"
                      value={ev.regularPrice}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditVariantsList((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, regularPrice: val } : row))
                        );
                      }}
                      className="h-8 px-2 rounded border border-[#dee2e6] min-w-0"
                    />
                    <input
                      type="number"
                      step="0.001"
                      aria-label="Sale Price KD"
                      placeholder="Sale KD"
                      value={ev.salePrice}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditVariantsList((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, salePrice: val } : row))
                        );
                      }}
                      className="h-8 px-2 rounded border border-[#dee2e6] min-w-0"
                    />
                    <input
                      type="number"
                      aria-label="Stock Qty"
                      placeholder="Stock"
                      value={ev.stockQty}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditVariantsList((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, stockQty: val } : row))
                        );
                      }}
                      className="h-8 px-2 rounded border border-[#dee2e6] min-w-0"
                    />

                    <div className="flex items-center gap-1.5 min-w-0">
                      {ev.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={ev.imageUrl}
                          alt={ev.name}
                          className="w-9 h-9 rounded object-cover border border-[#dee2e6] shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded bg-[#f1f3f5] border border-[#dee2e6] shrink-0 flex items-center justify-center text-[9px] text-[#6c757d]">
                          No Img
                        </div>
                      )}
                      <input
                        aria-label="Variant Image URL"
                        placeholder="Image URL"
                        value={ev.imageUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditVariantsList((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, imageUrl: val } : row))
                          );
                        }}
                        className="h-8 px-2 rounded border border-[#dee2e6] flex-1 min-w-0"
                      />
                      {editGallery.length > 0 && (
                        <select
                          aria-label="Select image from gallery"
                          value={editGallery.includes(ev.imageUrl) ? ev.imageUrl : ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) return;
                            setEditVariantsList((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, imageUrl: val } : row))
                            );
                          }}
                          className="h-8 px-1.5 rounded border border-[#dee2e6] bg-[#f8f9fa] text-[10px] max-w-[78px] shrink-0"
                        >
                          <option value="">Gallery</option>
                          {editGallery.map((gUrl, gIdx) => (
                            <option key={`${gUrl}-${gIdx}`} value={gUrl}>
                              #{gIdx + 1}
                            </option>
                          ))}
                        </select>
                      )}
                      <label className="h-8 px-2 rounded border border-[#dee2e6] bg-[#f8f9fa] hover:bg-[#e9ecef] text-[10px] font-bold inline-flex items-center cursor-pointer whitespace-nowrap shrink-0">
                        <span>R2</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={async (e) => {
                            if (e.target.files?.length) {
                              const urls = await uploadGalleryFiles(e.target.files);
                              if (urls[0]) {
                                setEditVariantsList((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, imageUrl: urls[0] } : row
                                  )
                                );
                              }
                            }
                          }}
                        />
                      </label>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setEditVariantsList((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, inStock: !row.inStock } : row
                            )
                          )
                        }
                        className={`h-7 px-2.5 rounded text-[10px] font-bold whitespace-nowrap shrink-0 ${
                          ev.inStock ? "bg-[#e8f5ee] text-[#198754]" : "bg-[#f8d7da] text-[#842029]"
                        }`}
                      >
                        {ev.inStock ? "In Stock" : "Out of Stock"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditVariantsList((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, published: !row.published } : row
                            )
                          )
                        }
                        className={`h-7 px-2.5 rounded text-[10px] font-bold whitespace-nowrap shrink-0 ${
                          ev.published ? "bg-[#e7f1ff] text-[#0d6efd]" : "bg-[#f1f3f5] text-[#6c757d]"
                        }`}
                      >
                        {ev.published ? "Visible" : "Hidden"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveEditVariant(idx)}
                        className="h-7 px-2.5 rounded bg-[#fff5f5] text-[#c53030] text-[10px] font-bold whitespace-nowrap shrink-0 hover:bg-[#ffe3e3]"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}

                <div className="pt-2 border-t border-[#e9ecef] grid sm:grid-cols-5 gap-2">
                  <input
                    placeholder="New Color/Size (e.g. Black - XL)"
                    value={editNewVarName}
                    onChange={(e) => setEditNewVarName(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Reg Price KD"
                    value={editNewVarPrice}
                    onChange={(e) => setEditNewVarPrice(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Sale Price KD"
                    value={editNewVarSalePrice}
                    onChange={(e) => setEditNewVarSalePrice(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                  <input
                    type="number"
                    placeholder="Stock"
                    value={editNewVarStock}
                    onChange={(e) => setEditNewVarStock(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                  <input
                    placeholder="Variant Image URL"
                    value={editNewVarImage}
                    onChange={(e) => setEditNewVarImage(e.target.value)}
                    className="h-9 px-2.5 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="h-10 px-4 rounded-xl border border-[#dee2e6] text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="h-10 px-5 rounded-xl bg-[#e91e63] text-white text-xs font-bold uppercase"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}