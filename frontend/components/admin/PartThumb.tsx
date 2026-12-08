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
