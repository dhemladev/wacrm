/** Official setup docs linked from the connect forms (Telesure R3). */
export function commerceGuideUrl(provider: 'shopify' | 'woocommerce'): string {
  return provider === 'shopify'
    ? 'https://help.shopify.com/en/manual/apps/app-types/custom-apps'
    : 'https://woocommerce.com/document/woocommerce-rest-api/';
}
