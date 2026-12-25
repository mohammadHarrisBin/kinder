/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // pg is a plain Node library with optional native bits; keep it unbundled.
  serverExternalPackages: ["pg"],
};

export default nextConfig;
