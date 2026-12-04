/**
 * Storefront pages the emails link to. The contract map names no pages for
 * these two flows yet; the storefront (F4) builds them at these paths.
 */
export const VERIFY_ACCOUNT_PATH = "/cuenta/verificar"
export const RESET_PASSWORD_PATH = "/cuenta/restablecer"

export const storefrontLink = (
  baseUrl: string,
  path: string,
  params: Record<string, string>,
): string => {
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&")
  return `${baseUrl}${path}?${query}`
}
