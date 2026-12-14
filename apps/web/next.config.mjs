/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export: the Nest API serves out/ at / (Mini App at /app, API same origin).
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ['@loveverse/i18n', '@loveverse/shared'],
};

export default nextConfig;
