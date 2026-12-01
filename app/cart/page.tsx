// app/cart/page.tsx
"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  CART_EVENT,
  clearCart,
  formatKD,
  getCartCount,
  getCartSubtotal,
  readCart,
  removeFromCart,
  updateCartQuantity,
  type CartItem,
} from "@/lib/cart";
import { DELIVERY_FEE_KD } from "@/lib/orders";
import { trackMetaEvent } from "@/components/meta-pixel";
import CheckoutSteps from "@/components/checkout-steps";

/* ============================================================
   CONSTANTS
   ============================================================ */
const SHIPPING_LOCATION: string = "Kuwait";

/* ============================================================
   ICONS
   ============================================================ */
function TrashIcon(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
    </svg>
  );
}

function CartEmptyIcon(): ReactNode {
  return (
    <svg width="68" height="68" viewBox="0 0 24 24" fill="none" stroke="#e91e63" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
      <path d="M3 6h18" />
      <path d="M16 10a4 4 0 0 1-8 0" />
    </svg>
  );
}

/* ============================================================
   CART ROW
   ============================================================ */
function CartRow({
  item,
  onQuantityChange,
  onRemove,
}: {
  item: CartItem;
  onQuantityChange: (id: string, quantity: number) => void;
  onRemove: (id: string) => void;
}): ReactNode {
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const showImage: boolean = Boolean(item.image) && !imgFailed;
  const lineTotal: number = item.price * item.quantity;
  const displayName: string = item.name?.trim() || "Product";

  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] md:grid-cols-[minmax(0,2.2fr)_1fr_1.1fr_1fr_36px] gap-3 sm:gap-4 md:gap-6 items-start md:items-center py-4 sm:py-5 border-b border-[#e9ecef] min-w-0">
      {/* Thumbnail + Product Title */}
      <div className="contents md:flex md:items-center md:gap-4 min-w-0">
        <Link
          href={`/product/${item.slug}`}
          className="block w-18 h-18 sm:w-20 sm:h-20 shrink-0 bg-[#f8f9fa] border border-[#e9ecef] rounded-lg overflow-hidden"
        >
          {showImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={item.image ?? undefined}
              alt={displayName}
              loading="eager"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[#f8f9fa]">
              <svg viewBox="0 0 200 150" className="max-h-10 w-auto" role="img" aria-label="Product image placeholder">
                <rect x="62" y="40" width="76" height="76" rx="14" fill="#ffffff" stroke="#212529" strokeWidth="5" />
                <rect x="76" y="22" width="48" height="20" rx="6" fill="#e91e63" />
                <circle cx="100" cy="80" r="16" fill="#fde4ec" />
              </svg>
            </div>
          )}
        </Link>

        <div className="min-w-0 flex-1">
          <Link
            href={`/product/${item.slug}`}
            className="block text-[13.5px] sm:text-[15px] font-semibold leading-snug text-[#212529] hover:text-[#e91e63] transition-colors line-clamp-2 wrap-break-word"
          >
            {displayName}
          </Link>
          <p className="md:hidden mt-1 text-[13px] font-medium text-[#6c757d] whitespace-nowrap">
            {formatKD(item.price)} each
          </p>
        </div>
      </div>

      {/* Price (desktop) */}
      <div className="hidden md:block text-[14.5px] font-medium text-[#212529] whitespace-nowrap">
        {formatKD(item.price)}
      </div>

      {/* Quantity */}
      <div className="col-span-2 md:col-span-1 flex items-center justify-between md:justify-start gap-3">
        <div className="flex items-center h-9.5 sm:h-10 border border-[#dee2e6] rounded-lg w-fit bg-white shrink-0">
          <button
            type="button"
            aria-label={`Decrease quantity of ${displayName}`}
            onClick={() => onQuantityChange(item.id, item.quantity - 1)}
            disabled={item.quantity <= 1}
            className="w-8 h-full text-[15px] font-semibold text-[#212529] hover:text-[#e91e63] disabled:opacity-40 disabled:hover:text-[#212529]"
          >
            −
          </button>
          <span className="w-8 text-center text-[13px] font-semibold whitespace-nowrap" aria-live="polite">
            {item.quantity}
          </span>
          <button
            type="button"
            aria-label={`Increase quantity of ${displayName}`}
            onClick={() => onQuantityChange(item.id, item.quantity + 1)}
            className="w-8 h-full text-[15px] font-semibold text-[#212529] hover:text-[#e91e63]"
          >
            +
          </button>
        </div>

        {/* Mobile inline subtotal + remove */}
        <div className="flex md:hidden items-center gap-3.5 shrink-0">
          <span className="text-[14px] font-bold text-[#e91e63] whitespace-nowrap">
            {formatKD(lineTotal)}
          </span>
          <button
            type="button"
            onClick={() => onRemove(item.id)}
            aria-label={`Remove ${displayName} from cart`}
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#6c757d] hover:text-[#e91e63] transition-colors whitespace-nowrap"
          >
            <TrashIcon />
            <span>Remove</span>
          </button>
        </div>
      </div>

      {/* Subtotal (desktop) */}
      <div className="hidden md:block text-[15px] font-bold text-[#e91e63] whitespace-nowrap">
        {formatKD(lineTotal)}
      </div>

      {/* Remove (desktop) */}
      <div className="hidden md:flex justify-end">
        <button
          type="button"
          onClick={() => onRemove(item.id)}
          aria-label={`Remove ${displayName} from cart`}
          className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[#6c757d] hover:text-[#e91e63] hover:bg-[#fff5f8] transition-colors"
        >
          <TrashIcon />
        </button>
      </div>
    </div>
  );
}

/* ============================================================
   TOTALS ROW
   ============================================================ */
function TotalRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: ReactNode;
  strong?: boolean;
}): ReactNode {
  return (
    <div className="flex items-start justify-between gap-3 py-3 border-b border-[#e9ecef] last:border-b-0">
      <span
        className={
          strong
            ? "text-[16px] font-bold text-[#212529] shrink-0"
            : "text-[13.5px] sm:text-[14px] text-[#6c757d] shrink-0"
        }
      >
        {label}
      </span>
      <span
        className={
          strong
            ? "text-[19px] font-extrabold text-[#e91e63] text-right whitespace-nowrap"
            : "text-[14px] font-semibold text-[#212529] text-right"
        }
      >
        {value}
      </span>
    </div>
  );
}

/* ============================================================
   PAGE
   ============================================================ */
export default function CartPage(): ReactNode {
  const [items, setItems] = useState<CartItem[]>([]);
  const [loaded, setLoaded] = useState<boolean>(false);

  useEffect(() => {
    const sync = (): void => setItems(readCart());
    sync();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoaded(true);
    window.addEventListener(CART_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CART_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const subtotal: number = useMemo(() => getCartSubtotal(items), [items]);
  const itemCount: number = useMemo(() => getCartCount(items), [items]);
  const shipping: number = items.length > 0 ? DELIVERY_FEE_KD : 0;
  const total: number = subtotal + shipping;

  const handleQuantityChange = (id: string, quantity: number): void => {
    updateCartQuantity(id, quantity);
  };

  const handleRemove = (id: string): void => {
    removeFromCart(id);
  };

  const handleClear = (): void => {
    clearCart();
  };

  const handleProceedToCheckout = (): void => {
    if (items.length === 0) return;
    trackMetaEvent("InitiateCheckout", {
      content_ids: items.map((item) => item.id),
      content_type: "product",
      value: Number(total.toFixed(3)),
      currency: "KWD",
      num_items: itemCount,
    });
  };

  return (
    <div className="w-full overflow-x-hidden">
      <section className="w-full bg-[#f8f9fa] border-b border-[#e9ecef]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-8">
          <CheckoutSteps current={0} />
        </div>
      </section>

      <section className="w-full bg-white py-5 sm:py-9 lg:py-12 pb-28 lg:pb-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {!loaded && (
            <div className="grid gap-6 lg:gap-8 lg:grid-cols-[1fr_380px]">
              <div className="space-y-4">
                <div className="h-24 bg-[#f8f9fa] border border-[#e9ecef] rounded-xl animate-pulse" />
                <div className="h-24 bg-[#f8f9fa] border border-[#e9ecef] rounded-xl animate-pulse" />
              </div>
              <div className="h-64 bg-[#f8f9fa] border border-[#e9ecef] rounded-xl animate-pulse" />
            </div>
          )}

          {loaded && items.length === 0 && (
            <div className="max-w-xl mx-auto text-center py-14 sm:py-16 border border-[#e9ecef] bg-[#f8f9fa] rounded-xl px-5 sm:px-6">
              <div className="flex justify-center mb-4 sm:mb-5">
                <CartEmptyIcon />
              </div>
              <h2 className="text-[19px] sm:text-[21px] font-bold text-[#212529]">
                Your cart is empty
              </h2>
              <p className="mt-2 text-[13.5px] sm:text-[14px] text-[#6c757d]">
                Looks like you haven&apos;t added anything yet.
              </p>
              <Link
                href="/shop"
                className="mt-6 inline-flex h-12 px-8 items-center justify-center bg-[#e91e63] hover:bg-[#c2185b] text-white text-[13px] font-semibold uppercase tracking-wide rounded-lg transition-colors whitespace-nowrap"
              >
                Continue shopping
              </Link>
            </div>
          )}

          {loaded && items.length > 0 && (
            <div className="grid gap-6 lg:gap-10 lg:grid-cols-[1fr_380px] items-start">
              <div className="min-w-0 bg-white border border-[#e9ecef] rounded-xl px-4 sm:px-6 py-2 shadow-[0_1px_4px_rgba(33,37,41,0.03)]">
                <div className="hidden md:grid grid-cols-[minmax(0,2.2fr)_1fr_1.1fr_1fr_36px] gap-6 py-3.5 border-b border-[#dee2e6] text-[12px] font-bold uppercase tracking-wider text-[#6c757d]">
                  <span>Product</span>
                  <span>Price</span>
                  <span>Quantity</span>
                  <span>Subtotal</span>
                  <span />
                </div>

                <div>
                  {items.map((item) => (
                    <CartRow
                      key={item.id}
                      item={item}
                      onQuantityChange={handleQuantityChange}
                      onRemove={handleRemove}
                    />
                  ))}
                </div>

                <div className="py-4 sm:py-5 flex flex-wrap items-center justify-between gap-3">
                  <Link
                    href="/shop"
                    className="inline-flex h-10 px-4 sm:px-5 items-center border border-[#dee2e6] bg-white rounded-lg text-[13px] font-semibold text-[#212529] hover:border-[#e91e63] hover:text-[#e91e63] transition-colors whitespace-nowrap"
                  >
                    ← Continue shopping
                  </Link>
                  <button
                    type="button"
                    onClick={handleClear}
                    className="text-[13px] font-medium text-[#6c757d] hover:text-[#e91e63] underline underline-offset-4 transition-colors whitespace-nowrap"
                  >
                    Clear cart
                  </button>
                </div>
              </div>

              <aside className="w-full min-w-0 lg:sticky lg:top-24 border border-[#e9ecef] bg-[#f8f9fa] rounded-xl p-4 sm:p-6 shadow-[0_1px_4px_rgba(33,37,41,0.03)]">
                <h2 className="text-[15px] sm:text-[16px] font-bold uppercase tracking-wide text-[#212529] pb-3.5 border-b border-[#dee2e6]">
                  Cart Totals
                </h2>

                <div className="mt-1">
                  <TotalRow
                    label="Subtotal"
                    value={<span className="whitespace-nowrap">{formatKD(subtotal)}</span>}
                  />
                  <TotalRow
                    label="Delivery"
                    value={
                      <span className="block">
                        <span className="block font-semibold whitespace-nowrap">
                          {formatKD(shipping)}
                        </span>
                        <span className="block text-[12.5px] text-[#6c757d] mt-0.5">
                          Delivery to {SHIPPING_LOCATION}
                        </span>
                      </span>
                    }
                  />
                  <TotalRow
                    label="Total"
                    value={<span className="whitespace-nowrap">{formatKD(total)}</span>}
                    strong
                  />
                </div>

                <Link
                  href="/checkout"
                  onClick={handleProceedToCheckout}
                  className="mt-5 flex h-12 sm:h-13 w-full items-center justify-center bg-[#e91e63] hover:bg-[#c2185b] active:scale-[0.99] text-white text-[13.5px] sm:text-[14px] font-bold uppercase tracking-wide rounded-lg transition-all whitespace-nowrap"
                >
                  Proceed to checkout
                </Link>
                <p className="mt-3 text-center text-[12px] text-[#6c757d]">
                  Taxes and final charges are confirmed at checkout.
                </p>
              </aside>
            </div>
          )}
        </div>
      </section>

      {loaded && items.length > 0 && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#e9ecef] px-4 py-3 shadow-[0_-4px_16px_rgba(33,37,41,0.08)]">
          <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6c757d]">
                Total ({itemCount} {itemCount === 1 ? "item" : "items"})
              </p>
              <p className="text-[17px] font-extrabold text-[#212529] whitespace-nowrap">
                {formatKD(total)}
              </p>
            </div>
            <Link
              href="/checkout"
              onClick={handleProceedToCheckout}
              className="h-11 px-5 bg-[#e91e63] hover:bg-[#c2185b] text-white text-[12.5px] font-bold uppercase tracking-wide rounded-lg inline-flex items-center justify-center transition-colors whitespace-nowrap shrink-0"
            >
              Checkout
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}