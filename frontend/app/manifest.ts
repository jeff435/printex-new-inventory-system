import type { MetadataRoute } from "next";

// Makes the system installable ("Add to Home screen" on phones, "Install app"
// in Chrome/Edge on laptops). It opens straight into the staff dashboard.
export default function manifest(): MetadataRoute.Manifest {
    return {
        name: "Printex Inventory System",
        short_name: "Printex",
        description: "Printex Engineers — parts inventory, stock statistics and proforma invoices.",
        start_url: "/admin",
        scope: "/",
        display: "standalone",
        orientation: "portrait-primary",
        background_color: "#f1f1f3",
        theme_color: "#ff3d00",
        categories: ["business", "productivity"],
        icons: [
            { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        shortcuts: [
            { name: "Parts catalogue", url: "/admin/products", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
            { name: "New proforma invoice", url: "/admin/proforma-invoices", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
        ],
    };
}
