"use client";

import Image from "next/image";
import { ChevronDown } from "lucide-react";
import { StorefrontLang, STOREFRONT_TEXT } from "@/lib/storefront-i18n";
import { buildImageKitUrl } from "@/lib/imagekit/url";

interface IntroSectionProps {
  lang?: StorefrontLang;
  hotline?: string;
  storeName?: string;
  storeSubtitle?: string;
  logoUrl?: string;
  isActive?: boolean;
  isStandaloneSection?: boolean;
  onScrollToProducts?: () => void;
  onScrollToWhyBuy?: () => void;
  onScrollToContact?: () => void;
}

export function IntroSection({
  lang = "bn",
  storeName,
  storeSubtitle,
  logoUrl,
  isActive = true,
  isStandaloneSection = true,
  onScrollToProducts,
  onScrollToWhyBuy,
  onScrollToContact,
}: IntroSectionProps) {
  const t = STOREFRONT_TEXT[lang];
  const displayName = storeName || t.introHeroTitle;
  const displaySubtitle = storeSubtitle || t.introHeroSubtitle;

  // Keep a real logo source present on the very first render; storefront settings may hydrate later.
  const stableLogoUrl = logoUrl || "https://ik.imagekit.io/twjxu4dds/branding/logo/1795163483948-riturosh-logo-transparent_scJRBS01f.webp";
  const optimizedLogoUrl = buildImageKitUrl(stableLogoUrl, {
    width: 256,
    height: 256,
    quality: 85,
    format: "auto",
  });

  const handleScrollToProducts = () => {
    if (onScrollToProducts) {
      onScrollToProducts();
      return;
    }
    const el = document.getElementById("products") || document.getElementById("product-0");
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
    }
  };

  const sectionContent = (
    <div className="relative z-10 w-full max-w-3xl sm:max-w-4xl mx-auto my-auto py-2 space-y-4 sm:space-y-6">
      {/* Brand Header */}
      <div className="text-center px-2">
        {/* Logo centered above brand name */}
        <div className="flex justify-center -mb-2 sm:-mb-3 md:-mb-4">
          <div className="relative -translate-y-4 sm:translate-y-0 w-28 h-28 sm:w-24 sm:h-24 md:w-28 md:h-28 lg:w-32 lg:h-32 shrink-0 flex items-center justify-center">
            {optimizedLogoUrl && (
              <Image
                src={optimizedLogoUrl}
                alt={displayName}
                width={224}
                height={224}
                loading="eager"
                fetchPriority="low"
                decoding="async"
                className="block w-full h-full object-contain"
              />
            )}
          </div>
        </div>

        <h1 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-black text-amber-950 dark:text-amber-50 tracking-tight leading-tight">
          {displayName}
        </h1>

        <p className="mt-1.5 sm:mt-2 text-sm sm:text-base md:text-lg text-stone-700 dark:text-stone-300 max-w-2xl mx-auto leading-relaxed font-normal">
          {displaySubtitle}
        </p>
      </div>

      {/* Product image replaces the statistics grid */}
      <div className="px-1 sm:px-2">
        <div className="relative w-full overflow-hidden rounded-2xl sm:rounded-3xl border border-amber-200/70 dark:border-stone-800 shadow-lg shadow-amber-950/10 bg-[#f7f0df]">
          <Image
            src="/images/jagery-hero.webp"
            alt="ঋতুরসের খেজুরের গুড়ের বিভিন্ন ধরন"
            width={1000}
            height={563}
            priority
            fetchPriority="high"
            quality={65}
            sizes="(max-width: 640px) 94vw, (max-width: 1024px) 88vw, 896px"
            className="block w-full aspect-[16/9] object-cover object-center"
          />
        </div>
      </div>

      {/* Bottom Action: "View Products & Order" */}
      <div className="text-center pt-1 pb-1">
        <button
          type="button"
          onClick={handleScrollToProducts}
          aria-label={lang === "bn" ? "পণ্য দেখুন ও অর্ডার করুন" : "View products and order"}
          className="inline-flex min-h-14 sm:min-h-16 items-center justify-center gap-2.5 bg-gradient-to-r from-amber-700 via-amber-500 to-orange-600 hover:from-amber-800 hover:via-amber-600 hover:to-orange-700 text-white font-black text-base sm:text-lg py-4 sm:py-4.5 px-8 sm:px-10 rounded-full border-2 border-amber-300/80 shadow-xl shadow-amber-900/25 ring-4 ring-amber-500/20 hover:ring-amber-500/35 hover:shadow-2xl active:scale-[0.97] transition-all touch-manipulation group cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-400"
        >
          <span>{t.viewProductsBtn}</span>
          <ChevronDown className="w-5 h-5 sm:w-6 sm:h-6 group-hover:translate-y-0.5 transition-transform" aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  if (!isStandaloneSection) {
    return (
      <div
        id="intro"
        className="w-full pt-2 sm:pt-4 pb-2 sm:pb-4 px-3 sm:px-6 md:px-12 relative text-stone-900 dark:text-stone-100 select-none"
      >
        {sectionContent}
      </div>
    );
  }

  return (
    <section
      id="intro"
      data-section-index="0"
      className="h-[100dvh] max-h-[100dvh] w-full snap-start snap-always shrink-0 flex flex-col pt-3.5 sm:pt-16 pb-16 sm:pb-8 px-3 sm:px-6 md:px-12 relative overflow-y-auto bg-gradient-to-b from-[#FAF8F5] via-[#FFFDF9] to-[#F5EEDB] dark:from-[#141210] dark:via-[#181512] dark:to-[#1e1711] text-stone-900 dark:text-stone-100 select-none scroll-smooth"
    >
      {/* Soft Ambient Warm Glow */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-5xl h-96 bg-gradient-to-b from-amber-300/35 via-amber-200/15 to-transparent dark:from-amber-950/30 dark:via-transparent dark:to-transparent pointer-events-none blur-3xl" />
      {sectionContent}
    </section>
  );
}

export default IntroSection;
