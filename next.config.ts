import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return [
      // A client whose base URL is the full endpoint posts to
      // /v1/chat/completions/chat/completions; collapse it instead of 404ing.
      {
        source: "/v1/chat/completions/chat/completions",
        destination: "/api/v1/chat/completions",
      },
      { source: "/v1/:path*", destination: "/api/v1/:path*" },
    ];
  },
  async headers() {
    return [
      {
        // Public, cheap and polled: let the CDN hold them for the intended
        // minute instead of Next's bare `public`.
        source: "/api/status",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=60, stale-while-revalidate=120",
          },
        ],
      },
      {
        source: "/api/v1/models",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=60, stale-while-revalidate=120",
          },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      {
        source: "/api/v1/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
          {
            key: "Access-Control-Allow-Headers",
            value:
              "Authorization, x-api-key, anthropic-version, anthropic-beta, content-type, x-stainless-lang, x-stainless-package-version, x-stainless-os, x-stainless-arch, x-stainless-runtime, x-stainless-runtime-version",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
