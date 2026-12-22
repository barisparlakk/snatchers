import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["shared", "sdk", "bots", "services"],
  // The NFT image route reads the creature art at run time.
  outputFileTracingIncludes: { "/nft/images/[file]": ["../../assets/creatures/normalized/*.png"] },
};

export default nextConfig;
