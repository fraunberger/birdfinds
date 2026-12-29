import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/security-headers";

// Browsers on other sites may only call the social API if an app origin is set.
// The site itself is same-origin and native apps ignore CORS, so neither needs it.
const appUrl = process.env.NEXT_PUBLIC_APP_URL;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders() },
      ...(appUrl
        ? [
            {
              source: "/api/social/:path*",
              headers: [
                { key: "Access-Control-Allow-Origin", value: appUrl },
                { key: "Access-Control-Allow-Methods", value: "GET,POST,DELETE,OPTIONS" },
                { key: "Access-Control-Allow-Headers", value: "Content-Type, Authorization" },
                { key: "Access-Control-Max-Age", value: "86400" },
              ],
            },
          ]
        : []),
    ];
  },
};

export default nextConfig;
