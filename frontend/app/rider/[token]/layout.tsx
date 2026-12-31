import type { Metadata, Viewport } from "next";

// The rider's page is opened from a private link: keep it out of search results, and never pass the
// link on to other sites (the map) as a referrer.
export const metadata: Metadata = {
    title: "Printex rider",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#14151a" };

export default function RiderLayout({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
