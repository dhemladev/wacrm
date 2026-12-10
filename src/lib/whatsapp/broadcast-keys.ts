/**
 * Reserved key inside `broadcasts.template_variables` holding the
 * header media URL (IMAGE / VIDEO / DOCUMENT templates) the wizard
 * collected. Stored so a server-side send — a scheduled broadcast, or a
 * resume of an interrupted one — uses the same media as the original,
 * instead of falling back to the template's sample URL. The leading
 * underscore keeps it apart from the numbered {{N}} variable mappings.
 */
export const HEADER_MEDIA_URL_KEY = '_header_media_url';

/** Read the stored header media URL, if any. */
export function storedHeaderMediaUrl(templateVariables: unknown): string | undefined {
  if (!templateVariables || typeof templateVariables !== 'object') return undefined;
  const raw = (templateVariables as Record<string, unknown>)[HEADER_MEDIA_URL_KEY];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}
