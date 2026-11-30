import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { Product } from "@/components/storefront/product";
import { buildPageSeoMetadata, getCachedSeoSettings } from "@/lib/seo-settings";

export const instant = true;

const STOREFRONT_LOGO =
  "https://ik.imagekit.io/twjxu4dds/branding/logo/1795163483948-riturosh-logo-transparent_scJRBS01f.webp";

function HomeLoading() {
  return (
    <main className="min-h-[100dvh] w-full flex flex-col items-center justify-start pt-3.5 sm:pt-16 px-3 bg-gradient-to-b from-[#FAF8F5] via-[#FFFDF9] to-[#F5EEDB] dark:from-[#141210] dark:via-[#181512] dark:to-[#1e1711]">
      <div className="relative -translate-y-4 sm:translate-y-0 w-28 h-28 sm:w-24 sm:h-24 md:w-28 md:h-28 lg:w-32 lg:h-32 shrink-0">
        <Image
          src={STOREFRONT_LOGO}
          alt="ঋতুরস"
          width={224}
          height={224}
          priority
          fetchPriority="high"
          className="block w-full h-full object-contain"
        />
      </div>
    </main>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const seo = await getCachedSeoSettings();
  const title = seo.homeTitle || seo.defaultTitle;
  const description = seo.homeDescription || seo.defaultDescription;

  return buildPageSeoMetadata(seo, {
    ...(seo.homeTitle ? { title: { absolute: seo.homeTitle } } : {}),
    ogTitle: title,
    description,
    canonicalPath: "/",
    url: seo.siteUrl,
  });
}

export default function HomePage() {
  return (
    <Suspense fallback={<HomeLoading />}>
      <Product autoScrollToProduct={false} />
    </Suspense>
  );
}
