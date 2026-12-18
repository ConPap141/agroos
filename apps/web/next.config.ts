import type { NextConfig } from 'next';

const isProd = process.env.NODE_ENV === 'production';
const origin = (u?: string) => {
  try {
    return u ? new URL(u).origin : '';
  } catch {
    return '';
  }
};

// Content Security Policy: the page may only load code from itself and talk to the API,
// the sign-in service and the map tile server. Next.js needs inline scripts and styles.
const mapHosts = [
  'https://*.arcgisonline.com',
  'https://tile.openstreetmap.org',
  'https://*.tile.openstreetmap.org',
  // Label fonts: the demo server is the development default; production sets NEXT_PUBLIC_MAP_GLYPHS.
  ...(process.env.NEXT_PUBLIC_MAP_GLYPHS ? [] : ['https://demotiles.maplibre.org']),
  ...['STANDARD', 'SATELLITE', 'TERRAIN', 'GLYPHS'].map((k) => origin(process.env[`NEXT_PUBLIC_MAP_${k}_TILES`] ?? process.env[`NEXT_PUBLIC_MAP_${k}`])),
].filter(Boolean);

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'" + (isProd ? '' : " 'unsafe-eval'"),
  "style-src 'self' 'unsafe-inline'",
  ["img-src", "'self'", 'data:', 'blob:', ...mapHosts].join(' '),
  "font-src 'self' data:",
  ['connect-src', "'self'", origin(process.env.NEXT_PUBLIC_API_URL), origin(process.env.NEXT_PUBLIC_SUPABASE_URL), ...mapHosts]
    .filter(Boolean)
    .join(' '),
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@agroos/shared'],
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: csp },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
