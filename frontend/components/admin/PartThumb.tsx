"use client";
import { useState } from "react";
import { Cog } from "lucide-react";

/** Product images are stored either as plain URL strings (older rows, the edit
 *  form) or as {url, alt} objects (generated media). Normalise to URL strings. */
export function imageUrls(product: { images?: any[]; thumbnail_url?: string | null }): string[] {
    const list = (product.images ?? [])
        .map((i: any) => (typeof i === "string" ? i : i?.url))
        .filter(Boolean) as string[];
    if (product.thumbnail_url && !list.includes(product.thumbnail_url)) list.unshift(product.thumbnail_url);
    return list;
}

export type PartImage = { url: string; alt?: string; credit_url?: string | null };

/** Same as imageUrls but keeps each image's alt text and photo-credit link. */
export function imageItems(product: { images?: any[]; thumbnail_url?: string | null }): PartImage[] {
    const items: PartImage[] = (product.images ?? [])
        .map((i: any) => (typeof i === "string" ? { url: i } : i && i.url ? { url: i.url, alt: i.alt, credit_url: i.credit_url } : null))
        .filter(Boolean) as PartImage[];
    if (product.thumbnail_url && !items.some((i) => i.url === product.thumbnail_url)) {
        items.unshift({ url: product.thumbnail_url });
    }
    return items;
}

/** Human label for a gallery image, from where it lives. */
export function imageLabel(url: string): string {
    if (url.includes("/parts/catalogue/")) return "Part photo";
    if (url.includes("/parts/photos/")) return "Representative photo";
    if (url.includes("-render")) return "Studio render";
    if (url.includes("-blueprint")) return "Technical blueprint";
    return "Photo";
}

/** Square part picture with a graceful fallback if the file is missing. */
export default function PartThumb({
    src, alt, className = "h-10 w-10 rounded-xl",
}: { src?: string | null; alt: string; className?: string }) {
    const [failed, setFailed] = useState(false);
    return (
        <span className={`flex shrink-0 items-center justify-center overflow-hidden bg-[#f1f2f4] ${className}`}>
            {src && !failed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
            ) : (
                <Cog size={16} className="text-[#a0a4ab]" />
            )}
        </span>
    );
}
