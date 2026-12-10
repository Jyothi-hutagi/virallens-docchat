import type { NextConfig } from "next";

const apiUrl = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // Compression would buffer the streamed (SSE) answers.
  compress: false,
  poweredByHeader: false,
  experimental: {
    // Rewrites buffer request bodies and silently truncate at 10MB by default, which breaks uploads.
    // Keep above the API's MAX_UPLOAD_MB so the API (not the proxy) enforces the limit with a clear error.
    proxyClientMaxBodySize: "40mb",
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
