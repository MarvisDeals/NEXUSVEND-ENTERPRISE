import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@nexusvend/core",
    "@nexusvend/schemas"
  ]
};

export default nextConfig;