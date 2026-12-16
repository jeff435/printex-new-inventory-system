import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Never ship .map files to the public internet in production — they
  // expose your original TypeScript/JSX source (component logic, API
  // shapes, comments) to anyone who opens devtools. Next.js already
  // defaults this to false, but it's set explicitly here so it can never
  // be silently flipped on by a future config change.
  productionBrowserSourceMaps: false,

  // Removes the "X-Powered-By: Next.js" response header. Framework
  // fingerprinting isn't a real vulnerability by itself, but there's no
  // reason to advertise it either.
  poweredByHeader: false,

  compress: true,

  // Identifies this build. The running app compares it with /api/version to
  // learn that a newer release is live (see components/UpdateWatcher.tsx).
  env: {
    NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now()),
  },

  // Security headers for every page. A strict script-src policy is deliberately not set
  // here: it needs a per-request nonce and a full list of the analytics / sign-in domains,
  // and a wrong list would take the site down. These settings stop clickjacking, plugin
  // and <base>-tag tricks, form hijacking, MIME sniffing and leaking of page addresses.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self), payment=(self)" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self' https://*.flutterwave.com",
          },
        ],
      },
    ];
  },

  // Photos uploaded without cloud storage are saved by the backend and served
  // from /media. Proxy that path so a relative "/media/…" URL works from any
  // device (laptop, phone on the LAN, a domain) without hard-coding a host.
  async rewrites() {
    const backend = process.env.BACKEND_INTERNAL_URL || "http://localhost:8000";
    return [{ source: "/media/:path*", destination: `${backend}/media/:path*` }];
  },
};

export default nextConfig;
