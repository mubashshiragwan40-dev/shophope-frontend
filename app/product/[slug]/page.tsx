// app/product/[slug]/page.tsx
import { Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import { fetchStorefrontProductBySlug } from "@/lib/supabase-storefront";
import ProductClient from "./product-client";

const SITE_URL: string = "https://shophope.online";

function stripHtml(html: string | null | undefined): string {
  if (!html) return "";
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const product = await fetchStorefrontProductBySlug(slug).catch(() => null);

  if (!product) {
    return {
      title: "Product Details",
      alternates: { canonical: `/product/${slug}` },
    };
  }

  const priceStr =
    product.effectivePriceNum !== null && Number.isFinite(product.effectivePriceNum)
      ? product.effectivePriceNum.toFixed(3)
      : null;
  const cleanDesc =
    stripHtml(product.shortDescription) ||
    stripHtml(product.description) ||
    `Buy ${product.name} online in Kuwait at Shop & Hope. Fast Kuwait delivery & Cash on Delivery available.`;
  const metaDesc = cleanDesc.slice(0, 158);
  const titleText = priceStr
    ? `${product.name} (KD ${priceStr}) in Kuwait`
    : `${product.name} in Kuwait`;
  const imageUrl = product.image?.sourceUrl || `${SITE_URL}/logo.png`;

  return {
    title: titleText,
    description: metaDesc,
    alternates: {
      canonical: `/product/${product.slug}`,
    },
    openGraph: {
      type: "website",
      url: `${SITE_URL}/product/${product.slug}`,
      title: `${titleText} | Shop & Hope Kuwait`,
      description: metaDesc,
      images: [
        {
          url: imageUrl,
          alt: product.name,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: `${titleText} | Shop & Hope Kuwait`,
      description: metaDesc,
      images: [imageUrl],
    },
  };
}

async function ProductJsonLd({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<ReactNode> {
  const { slug } = await params;
  const product = await fetchStorefrontProductBySlug(slug).catch(() => null);
  if (!product) return null;

  const priceStr =
    product.effectivePriceNum !== null && Number.isFinite(product.effectivePriceNum)
      ? product.effectivePriceNum.toFixed(3)
      : null;
  const category = product.productCategories?.nodes?.[0];
  const productUrl = `${SITE_URL}/product/${product.slug}`;
  const imageUrl = product.image?.sourceUrl || `${SITE_URL}/logo.png`;
  const description =
    stripHtml(product.shortDescription) ||
    stripHtml(product.description) ||
    product.name;

  const breadcrumbItems: Array<Record<string, unknown>> = [
    { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
    { "@type": "ListItem", position: 2, name: "Shop", item: `${SITE_URL}/shop` },
  ];

  if (category) {
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 3,
      name: category.name,
      item: `${SITE_URL}/shop?category=${category.slug}`,
    });
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 4,
      name: product.name,
      item: productUrl,
    });
  } else {
    breadcrumbItems.push({
      "@type": "ListItem",
      position: 3,
      name: product.name,
      item: productUrl,
    });
  }

  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        name: product.name,
        image: product.galleryImages.length > 0 ? product.galleryImages : [imageUrl],
        description,
        sku: product.sku || String(product.databaseId),
        brand: {
          "@type": "Brand",
          name: "Shop & Hope",
        },
        ...(priceStr
          ? {
              offers: {
                "@type": "Offer",
                url: productUrl,
                priceCurrency: "KWD",
                price: priceStr,
                availability:
                  product.stockStatus === "OUT_OF_STOCK"
                    ? "https://schema.org/OutOfStock"
                    : "https://schema.org/InStock",
                itemCondition: "https://schema.org/NewCondition",
                seller: {
                  "@type": "Organization",
                  name: "Shop & Hope",
                },
              },
            }
          : {}),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: breadcrumbItems,
      },
    ],
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}

export default function ProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}): ReactNode {
  return (
    <>
      <Suspense fallback={null}>
        <ProductJsonLd params={params} />
      </Suspense>
      <Suspense fallback={null}>
        <ProductClient />
      </Suspense>
    </>
  );
}