// app/featured/layout.tsx
import type { ReactNode } from "react";
import type { Metadata } from "next";

const SITE_URL: string = "https://www.shophope.online";

export const metadata: Metadata = {
  title: "Featured Products in Kuwait | Editor's Picks & Best Deals",
  description:
    "Shop curated featured fashion, handbags, beauty & everyday essentials in Kuwait at Shop & Hope. Verified quality, KD pricing, and fast Cash on Delivery.",
  alternates: {
    canonical: "/featured",
  },
  openGraph: {
    type: "website",
    url: `${SITE_URL}/featured`,
    title: "Featured Products in Kuwait | Shop & Hope Kuwait",
    description:
      "Discover handpicked featured arrivals and top-value deals across Kuwait at shophope.online.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Featured Products in Kuwait | Shop & Hope Kuwait",
    description:
      "Discover handpicked featured arrivals and top-value deals across Kuwait at shophope.online.",
  },
};

const FEATURED_SCHEMA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "CollectionPage",
      "@id": `${SITE_URL}/featured/#collection`,
      url: `${SITE_URL}/featured`,
      name: "Featured Products — Shop & Hope Kuwait",
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
        { "@type": "ListItem", position: 2, name: "Featured", item: `${SITE_URL}/featured` },
      ],
    },
  ],
};

export default function FeaturedLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(FEATURED_SCHEMA) }}
      />
      {children}
    </>
  );
}