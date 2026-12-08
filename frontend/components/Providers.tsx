"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "react-hot-toast";
import { useEffect, useState } from "react";
import UpdateWatcher from "@/components/UpdateWatcher";
import { startQueryPersistence } from "@/lib/queryPersist";
import { api } from "@/lib/api";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, staleTime: 60_000, gcTime: 24 * 60 * 60 * 1000, refetchOnWindowFocus: false },
        },
      })
  );

  useEffect(() => startQueryPersistence(queryClient), [queryClient]);

  // Any successful change (stock added/removed, price edited, invoice raised,
  // order received…) marks every cached figure out of date, so the dashboard,
  // statistics and lists re-read the server instead of showing a stale total.
  // Pages on screen refresh straight away; the rest refresh when opened.
  useEffect(() => {
    let timer: number | undefined;
    const id = api.interceptors.response.use((res) => {
      const method = (res.config.method || "get").toLowerCase();
      const url = res.config.url || "";
      if (method !== "get" && !/^\/?(auth|chat)/.test(url)) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => queryClient.invalidateQueries(), 250);
      }
      return res;
    });
    return () => { api.interceptors.response.eject(id); window.clearTimeout(timer); };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <UpdateWatcher />
      <Toaster
        position="top-center"
        toastOptions={{
          duration: 3500,
          style: { borderRadius: "8px", fontSize: "14px" },
        }}
      />
    </QueryClientProvider>
  );
}
