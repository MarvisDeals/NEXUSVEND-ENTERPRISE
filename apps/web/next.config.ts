import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@nexusvend/core",
    "@nexusvend/db",
    "@nexusvend/schemas",
    "@nexusvend/services"
  ]
};

export default nextConfig;