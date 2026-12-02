import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  reactCompiler: true,
  typedRoutes: true,
  // The Kafka client resolves its own files through import.meta.url, which only works unbundled.
  serverExternalPackages: ['@platformatic/kafka'],
  // Every action takes the caller secret as its first argument, which the invocation log would print.
  logging: { serverFunctions: false },
  // The development server refuses hot reload to a page opened under a host name missing from this list.
  allowedDevOrigins: process.env.ALLOWED_DEV_ORIGINS?.split(',') ?? [],
}

export default nextConfig
