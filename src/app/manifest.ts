import type { MetadataRoute } from 'next';

/** Telesure R5: installable app (Add to Home screen / Install). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Telesure WACRM',
    short_name: 'WACRM',
    description: 'WhatsApp inbox, broadcasts and automations by Telesure.',
    start_url: '/inbox',
    scope: '/',
    display: 'standalone',
    background_color: '#08194a',
    theme_color: '#08194a',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
