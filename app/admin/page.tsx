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
  variations?: ProductVariationRecord[];
}

interface ImportResult {
  success: boolean;
  totalRowsParsed: number;
  categoriesSynced: number;
  productsImported: number;
  variationsImported: number;
}

function moneyNum(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

function buildWhatsAppLink(order: OrderRecord): string {
  const digits = String(order.customer_phone || "").replace(/\D/g, "");
  const waDigits = /^[569]\d{7}$/.test(digits) ? `965${digits}` : digits;
  const text = `Hello ${order.customer_name}, regarding your Shop & Hope order #${order.order_number} (KD ${moneyNum(order.total).toFixed(3)}). Could you please share your WhatsApp/Google Maps location pin for delivery?`;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(text)}`;
}

export default function AdminDashboardPage(): ReactNode {
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [tokenInput, setTokenInput] = useState<string>("");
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
  const [printOrders, setPrintOrders] = useState<OrderRecord[]>([]);
  const [pinDrafts, setPinDrafts] = useState<Record<number, string>>({});
  const [statusDrafts, setStatusDrafts] = useState<Record<number, string>>({});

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
  const [pName, setPName] = useState<string>("");
  const [pSku, setPSku] = useState<string>("");
  const [pRegPrice, setPRegPrice] = useState<string>("");
  const [pSalePrice, setPSalePrice] = useState<string>("");
  const [pStock, setPStock] = useState<string>("10");
  const [pGallery, setPGallery] = useState<string[]>([]);
  const [pVariants, setPVariants] = useState<
    Array<{ name: string; price: string; stock: string; image: string }>
  >([]);
  const [vName, setVName] = useState<string>("");
  const [vPrice, setVPrice] = useState<string>("");
  const [vStock, setVStock] = useState<string>("5");
  const [savingProduct, setSavingProduct] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);

  // CSV & R2 Media Hub state
  const [csvText, setCsvText] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [importing, setImporting] = useState<boolean>(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [uploadingImg, setUploadingImg] = useState<boolean>(false);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);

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
        body: JSON.stringify({ token: tokenInput }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Login failed");
      setAuthenticated(true);
      setTokenInput("");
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

  const uploadGalleryFiles = async (files: FileList | File[]): Promise<string[]> => {
    const urls: string[] = [];
    setUploadingImg(true);
    setErrorMsg(null);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("folder", "products");
        const res = await fetch("/api/media/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Image upload failed");
        urls.push(String(data.url));
        setUploadedUrl(`${data.url} (${data.sizeKb} KB WebP)`);
      }
      return urls;
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Image upload failed.");
      return urls;
    } finally {
      setUploadingImg(false);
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
    setPrintOrders(list);
    setTimeout(() => {
      window.print();
    }, 150);
  };

  const exportDriverManifestCsv = (): void => {
    const target =
      selectedOrderIds.length > 0
        ? orders.filter((o) => selectedOrderIds.includes(o.id))
        : orders.filter((o) => o.status !== "cancelled");

    const rows = [
      ["Order #", "Customer", "Phone", "Governorate", "Area", "Address", "Pin URL", "COD (KD)", "Status"],
      ...target.map((o) => [
        o.order_number,
        o.customer_name,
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
          regular_price: pRegPrice ? Number(pRegPrice) : null,
          sale_price: pSalePrice ? Number(pSalePrice) : null,
          stock_qty: pStock ? Number(pStock) : null,
          in_stock: true,
          published: true,
          gallery_images: pGallery,
          variations: pVariants.map((v) => ({
            name: v.name,
            regular_price: v.price ? Number(v.price) : null,
            stock_qty: v.stock ? Number(v.stock) : null,
            image_url: v.image || pGallery[0] || null,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save product");
      setBannerMsg(`Product "${data.product?.name}" created in Supabase!`);
      setPName("");
      setPSku("");
      setPRegPrice("");
      setPSalePrice("");
      setPGallery([]);
      setPVariants([]);
      await loadProducts();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save product.");
    } finally {
      setSavingProduct(false);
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
    setBannerMsg(`Updated "${prod.name}".`);
    await loadProducts();
  };

  const handleDeleteProduct = async (prod: ProductRecord): Promise<void> => {
    if (!window.confirm(`Delete "${prod.name}" permanently?`)) return;
    const res = await fetch(`/api/admin/products?id=${prod.id}`, { method: "DELETE" });
    if (res.ok) {
      setBannerMsg(`Deleted "${prod.name}".`);
      await loadProducts();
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
          className="w-full max-w-md bg-white border border-[#e9ecef] rounded-2xl p-6 shadow-xs space-y-4"
        >
          <p className="text-xs font-bold uppercase tracking-wider text-[#e91e63]">
            Shop &amp; Hope Admin
          </p>
          <h1 className="text-2xl font-bold text-[#212529]">Secure Session Login</h1>
          <p className="text-xs text-[#6c757d]">
            Authenticated via HttpOnly cookie session (never saved in localStorage).
          </p>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Enter ADMIN_IMPORT_TOKEN"
            className="w-full h-11 px-3.5 rounded-xl border border-[#dee2e6] text-sm"
          />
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
      {/* Thermal 4x6 Print View (visible when printing labels) */}
      {printOrders.length > 0 && (
        <div className="hidden print:block bg-white text-black">
          {printOrders.map((po) => (
            <div
              key={po.id}
              className="w-[4in] h-[6in] border-2 border-black p-4 mb-4 flex flex-col justify-between break-after-page"
            >
              <div>
                <div className="flex justify-between items-center border-b-2 border-black pb-2">
                  <span className="font-extrabold text-base">SHOP &amp; HOPE KUWAIT</span>
                  <span className="font-mono font-bold text-sm">#{po.order_number}</span>
                </div>
                <div className="mt-2 text-xs">
                  <p><strong>Customer:</strong> {po.customer_name}</p>
                  <p><strong>Phone:</strong> {po.customer_phone}</p>
                  <p><strong>Gov / Area:</strong> {po.shipping_address?.state} - {po.shipping_address?.city}</p>
                  <p><strong>Address:</strong> {po.shipping_address?.address_1}</p>
                  {po.shipping_address?.location_pin_url && (
                    <p className="truncate"><strong>Pin:</strong> {po.shipping_address.location_pin_url}</p>
                  )}
                </div>
                <div className="mt-2 border-t border-black pt-1 text-xs">
                  <strong>Items:</strong>
                  {(po.items || []).map((it, i) => (
                    <div key={i}>{it.name} × {it.quantity}</div>
                  ))}
                </div>
              </div>
              <div className="border-t-2 border-black pt-2 flex justify-between items-center">
                <span className="text-xs font-mono">QR/CODE: {po.order_number}</span>
                <span className="text-lg font-extrabold">COD: KD {moneyNum(po.total).toFixed(3)}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6 print:hidden">
        {/* Header */}
        <div className="bg-white rounded-2xl border border-[#e9ecef] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#e91e63]">
              Shop &amp; Hope Operations Console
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
            <div className="bg-white border border-[#e9ecef] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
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
              {orders.map((ord) => {
                const checked = selectedOrderIds.includes(ord.id);
                return (
                  <div
                    key={ord.id}
                    className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedOrderIds((prev) =>
                              e.target.checked ? [...prev, ord.id] : prev.filter((x) => x !== ord.id)
                            )
                          }
                        />
                        <div>
                          <span className="font-mono font-bold text-sm text-[#212529]">
                            #{ord.order_number}
                          </span>
                          <span className="ml-2 text-sm font-semibold text-[#495057]">
                            {ord.customer_name} ({ord.customer_phone})
                          </span>
                        </div>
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
                      </div>
                    </div>

                    <p className="text-xs text-[#6c757d]">
                      {ord.shipping_address?.state} — {ord.shipping_address?.city} ·{" "}
                      {ord.shipping_address?.address_1}
                    </p>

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
                        className="h-9 px-3 rounded-lg border border-[#dee2e6] text-xs flex-1 min-w-[200px]"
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

        {/* TAB 2: PRODUCTS, VARIANTS & MULTI-IMAGE GALLERY */}
        {activeTab === "products" && (
          <div className="space-y-6">
            <form
              onSubmit={handleAddSingleProduct}
              className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-4"
            >
              <h2 className="text-lg font-bold text-[#212529]">
                Add Product + Variants + R2 Gallery
              </h2>
              <div className="grid sm:grid-cols-4 gap-3">
                <input
                  required
                  placeholder="Product Name"
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm sm:col-span-2"
                />
                <input
                  placeholder="SKU (optional)"
                  value={pSku}
                  onChange={(e) => setPSku(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                />
                <input
                  type="number"
                  placeholder="Stock Qty"
                  value={pStock}
                  onChange={(e) => setPStock(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                />
                <input
                  type="number"
                  step="0.001"
                  placeholder="Regular Price (KD)"
                  value={pRegPrice}
                  onChange={(e) => setPRegPrice(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                />
                <input
                  type="number"
                  step="0.001"
                  placeholder="Sale Price (KD)"
                  value={pSalePrice}
                  onChange={(e) => setPSalePrice(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-[#dee2e6] text-sm"
                />
              </div>

              {/* Drag & Drop Multi-Image R2 Gallery */}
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
                  <div className="mt-3 flex flex-wrap gap-2 justify-center">
                    {pGallery.map((url, idx) => (
                      <div key={idx} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`Gallery ${idx + 1}`}
                          className="w-16 h-16 object-cover rounded-lg border"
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
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Variant Builder */}
              <div className="bg-[#f8f9fa] rounded-xl p-3 space-y-2">
                <p className="text-xs font-bold text-[#212529]">
                  Add Size / Color Variants (optional)
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    placeholder="Variant (e.g. Red - L)"
                    value={vName}
                    onChange={(e) => setVName(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] bg-white text-xs"
                  />
                  <input
                    type="number"
                    step="0.001"
                    placeholder="Price KD"
                    value={vPrice}
                    onChange={(e) => setVPrice(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] bg-white text-xs w-28"
                  />
                  <input
                    type="number"
                    placeholder="Stock"
                    value={vStock}
                    onChange={(e) => setVStock(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-[#dee2e6] bg-white text-xs w-24"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!vName.trim()) return;
                      setPVariants((prev) => [
                        ...prev,
                        { name: vName.trim(), price: vPrice, stock: vStock, image: pGallery[0] || "" },
                      ]);
                      setVName("");
                    }}
                    className="h-9 px-3 rounded-lg bg-[#212529] text-white text-xs font-bold"
                  >
                    + Add Variant
                  </button>
                </div>
                {pVariants.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {pVariants.map((v, i) => (
                      <span
                        key={i}
                        className="text-xs bg-white border border-[#dee2e6] px-2.5 py-1 rounded-lg"
                      >
                        {v.name} · KD {v.price || pRegPrice || "0"} · Qty {v.stock}
                      </span>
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

            {/* All Products & Quick Edit */}
            <div className="bg-white border border-[#e9ecef] rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-[#212529]">
                  All Products ({loadingProducts ? "..." : products.length})
                </h2>
                <button
                  type="button"
                  onClick={() => void loadProducts()}
                  className="h-9 px-3 rounded-lg bg-[#f1f3f5] text-xs font-bold"
                >
                  Refresh
                </button>
              </div>
              <div className="divide-y divide-[#e9ecef]">
                {products.map((prod) => (
                  <div
                    key={prod.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {prod.primary_image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={prod.primary_image}
                          alt={prod.name}
                          className="w-12 h-12 rounded-lg object-cover border"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg bg-[#f1f3f5]" />
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#212529] truncate">{prod.name}</p>
                        <p className="text-xs text-[#6c757d]">
                          SKU: {prod.sku} · Reg: KD {moneyNum(prod.regular_price).toFixed(3)} · Sale:{" "}
                          {prod.sale_price ? `KD ${moneyNum(prod.sale_price).toFixed(3)}` : "—"} ·
                          Variants: {prod.variations?.length || 0}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void handleQuickProductPatch(prod, { published: !prod.published })
                        }
                        className={`h-8 px-3 rounded-lg text-xs font-bold ${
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
                        className="h-8 px-3 rounded-lg border border-[#dee2e6] text-xs font-semibold"
                      >
                        {prod.in_stock ? "In Stock" : "Out of Stock"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProduct(prod)}
                        className="h-8 px-3 rounded-lg bg-[#fff5f5] text-[#c53030] text-xs font-bold"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: BULK CSV & R2 MEDIA HUB */}
        {activeTab === "csv" && (
          <div className="space-y-6">
            <form
              onSubmit={handleImportSubmit}
              className="bg-white rounded-2xl border border-[#e9ecef] p-6 space-y-5"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[#e9ecef] pb-3">
                <h2 className="text-lg font-bold text-[#212529]">Bulk CSV Product Importer</h2>
                {fileName && (
                  <span className="text-xs font-semibold text-[#c2185b] bg-[#fce4ec] px-3 py-1 rounded-full">
                    {fileName}
                  </span>
                )}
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

            <div className="bg-white rounded-2xl border border-[#e9ecef] p-6 space-y-4">
              <h2 className="text-lg font-bold text-[#212529] border-b border-[#e9ecef] pb-3">
                Instant WebP + Cloudflare R2 Image Uploader
              </h2>
              <input
                type="file"
                accept="image/*"
                onChange={async (e) => {
                  if (e.target.files?.length) await uploadGalleryFiles(e.target.files);
                }}
                disabled={uploadingImg}
                className="block w-full text-sm text-[#495057] file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:uppercase file:bg-[#212529] file:text-white hover:file:bg-[#e91e63] cursor-pointer"
              />
              {uploadingImg && (
                <p className="text-xs text-[#6c757d]">Compressing to WebP &amp; uploading to R2...</p>
              )}
              {uploadedUrl && (
                <div className="p-3 rounded-xl bg-[#f8f9fa] border border-[#e9ecef] text-xs break-all">
                  <span className="font-bold text-[#212529]">CDN URL: </span>
                  <span className="text-[#c2185b] font-mono">{uploadedUrl}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}