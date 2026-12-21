import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// Production is a static export the nekopi server ships; `next dev` proxies the
// API to a running `nekopi dashboard` instead, since exports cannot rewrite.
export default function config(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    const api = process.env.NEKOPI_DASHBOARD_API ?? "http://127.0.0.1:4747";
    return { rewrites: async () => [{ source: "/api/:path*", destination: `${api}/api/:path*` }] };
  }
  return { output: "export", images: { unoptimized: true }, poweredByHeader: false };
}
