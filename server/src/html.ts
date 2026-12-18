import type { ProfileConfig } from './types.js';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function renderIndexHtml(
  templateHtml: string,
  profile: ProfileConfig
): string {
  const title = escapeHtml(profile.site.title);
  const description = escapeHtml(profile.site.description);
  const monogram = escapeHtml(profile.identity.monogram);

  return templateHtml
    .replaceAll('__SITE_TITLE__', title)
    .replaceAll('__SITE_DESCRIPTION__', description)
    .replaceAll('__SITE_MONOGRAM__', monogram);
}
