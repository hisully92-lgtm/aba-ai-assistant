/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async redirects() {
    return [
      // The old browser version of the mobile app now points people to the real apps.
      { source: "/app", destination: "/download", permanent: false },
      { source: "/app/:path*", destination: "/download", permanent: false },
    ];
  },
};

module.exports = nextConfig;
