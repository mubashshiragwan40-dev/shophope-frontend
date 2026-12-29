// components/site-footer.tsx
import Link from "next/link";
import type { ReactNode } from "react";

const LOGO_SRC: string = "/logo.png";
const LOGO_WIDTH: number = 178;
const LOGO_HEIGHT: number = 128;
const LEGAL_BUSINESS_NAME: string = "شركة مكافاه لبيع بالتجزئة للهدايا والكماليات";

const SOCIAL_LINKS: Array<{ label: string; href: string }> = [
  { label: "Facebook", href: "https://www.facebook.com/shopandhopekuwait" },
  { label: "Instagram", href: "https://www.instagram.com/shopandhope_kuwait" },
  { label: "TikTok", href: "https://www.tiktok.com/@shopandhopekuwait" },
];

const ADDRESS_LINES: string[] = [
  "Plot 007, Parcel 000025",
  "Building of Sons of Suleiman Al-Lahib Co., Floor S1, Shop 1",
  "Abdulla Al-Salem St, Al-Qibla",
  "Kuwait City, Capital Governorate 13001",
  "Kuwait",
];

const PHONE: { display: string; href: string } = {
  display: "+965 99429456",
  href: "https://wa.me/96599429456",
};

const EMAIL: string = "customercare@shophope.online";

export default function SiteFooter(): ReactNode {
  return (
    <footer className="w-full overflow-x-hidden bg-[#212529] text-white border-t border-[#343a40]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-11 grid gap-5 sm:gap-8 sm:grid-cols-2 lg:grid-cols-4 min-w-0">
        <div className="min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={LOGO_SRC}
            alt="Shop & Hope"
            width={LOGO_WIDTH}
            height={LOGO_HEIGHT}
            className="h-12 sm:h-14 w-auto max-w-42.5 object-contain bg-white p-1.5 rounded-lg"
          />
          <p className="mt-3 text-xs sm:text-[13.5px] text-white/75 leading-relaxed">
            Best Deal Here. Fashion, beauty, electronics and more for the whole family across Kuwait.
          </p>
          <p className="mt-2 text-xs text-white/80 leading-relaxed" dir="rtl">
            {LEGAL_BUSINESS_NAME}
          </p>
        </div>

        <div className="min-w-0">
          <h3 className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.18em] text-white mb-2.5 sm:mb-3">
            Quick Link
          </h3>
          <ul className="space-y-1.5 sm:space-y-2 text-xs sm:text-[13.5px] text-white/75">
            <li>
              <Link href="/refund-policy" className="hover:text-[#ff4081] transition-colors">
                Refund and Returns Policy
              </Link>
            </li>
            <li>
              <Link href="/privacy-policy" className="hover:text-[#ff4081] transition-colors">
                Privacy Policy
              </Link>
            </li>
            <li>
              <Link href="/orders" className="hover:text-[#ff4081] transition-colors">
                Orders Tracking
              </Link>
            </li>
          </ul>
        </div>

        <div className="min-w-0">
          <h3 className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.18em] text-white mb-2.5 sm:mb-3">
            Social Media
          </h3>
          <ul className="space-y-1.5 sm:space-y-2 text-xs sm:text-[13.5px] text-white/75">
            {SOCIAL_LINKS.map((item) => (
              <li key={item.label}>
                <a
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[#ff4081] transition-colors"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>

        <div className="min-w-0">
          <h3 className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.18em] text-white mb-2.5 sm:mb-3">
            Contact Info
          </h3>
          <ul className="space-y-1.5 sm:space-y-2 text-xs sm:text-[13.5px] text-white/75">
            <li>
              {ADDRESS_LINES.map((line) => (
                <span key={line} className="block leading-relaxed">
                  {line}
                </span>
              ))}
            </li>
            <li>
              Phone / WhatsApp:{" "}
              <a
                href={PHONE.href}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[#ff4081] transition-colors whitespace-nowrap"
              >
                {PHONE.display}
              </a>
            </li>
            <li>
              Mail:{" "}
              <a
                href={`mailto:${EMAIL}`}
                className="hover:text-[#ff4081] transition-colors break-all sm:break-normal"
              >
                {EMAIL}
              </a>
            </li>
          </ul>
        </div>
      </div>

      <div className="border-t border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-24 md:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-white/65 min-w-0">
          <p>© 2026 Shop &amp; Hope – All rights reserved.</p>
          <p dir="rtl" className="text-white/80">
            {LEGAL_BUSINESS_NAME}
          </p>
        </div>
      </div>
    </footer>
  );
}
