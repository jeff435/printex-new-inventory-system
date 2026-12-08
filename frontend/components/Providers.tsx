"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "react-hot-toast";
import { useEffect, useState } from "react";
import UpdateWatcher from "@/components/UpdateWatcher";
import { startQueryPersistence } from "@/lib/queryPersist";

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
