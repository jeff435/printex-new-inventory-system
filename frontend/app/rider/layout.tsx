import type { Metadata, Viewport } from "next";

// The riders' page is for riders only: keep it out of search results, and never pass its address on to
// other sites (the map) as a referrer.
export const metadata: Metadata = {
    title: "Printex riders",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#14151a" };

export default function RiderLayout({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
