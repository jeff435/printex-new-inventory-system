// Shillings per US dollar, for showing a dollar buying price in KSh as well.
// Display only: stored prices are never converted. The figure lives on the
// server so every phone and laptop uses the same one.
import { useQuery } from "@tanstack/react-query";
import { analyticsApi } from "@/lib/api";

export const USD_RATE_KEY = ["usd-rate"];

/** The current rate, or undefined while loading / for roles that don't see costs. */
export function useUsdRate(enabled = true): number | undefined {
    const { data } = useQuery({
        queryKey: USD_RATE_KEY,
        queryFn: () => analyticsApi.exchangeRate().then((r) => Number(r.data.usd_to_kes)),
        enabled,
        refetchInterval: 20_000,
        refetchOnWindowFocus: true,
        staleTime: 5_000,
    });
    return enabled ? data : undefined;
}

/** "KSh 5,762,105" for a whole-dollar figure; "" until both numbers are known. */
export function kshFromUsd(usd: number | string | null | undefined, rate: number | undefined): string {
    if (rate === undefined || usd === null || usd === undefined || Number.isNaN(Number(usd))) return "";
    return `KSh ${Math.round(Number(usd) * rate).toLocaleString("en-KE")}`;
}
