import { describe, expect, it } from 'vitest';
import { escapeHtml, renderIndexHtml } from '../src/html.js';
import type { ProfileConfig } from '../src/types.js';

const SAMPLE_HTML = `<!doctype html>
<html>
  <head>
    <title>__SITE_TITLE__</title>
    <meta name="description" content="__SITE_DESCRIPTION__" />
    <link rel="icon" href="data:image/svg+xml,<text>__SITE_MONOGRAM__</text>" />
  </head>
  <body></body>
</html>`;

const SAMPLE_PROFILE: ProfileConfig = {
  site: {
    domain: '示例站点.com',
    title: '示例 · 示例站点.com',
    description: '测试 <script> & "引号"',
    subtitle: 'Builder',
  },
  identity: {
    name: '示例',
    handle: 'demo',
    monogram: 'D&M',
    roles: ['Builder'],
    bio: 'Bio',
    location: 'CN',
    statusText: 'online',
  },
  chat: {
    welcomeHeading: 'Hi',
    welcomeIntro: 'Intro',
    inputPlaceholder: 'Ask',
  },
  links: [],
  starterPrompts: [],
};

describe('escapeHtml', () => {
  it('escapes special HTML characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
    );
  });
});

describe('renderIndexHtml', () => {
  it('injects escaped site title, description, and monogram into HTML shell', () => {
    const html = renderIndexHtml(SAMPLE_HTML, SAMPLE_PROFILE);
    expect(html).toContain('<title>示例 · 示例站点.com</title>');
    expect(html).toContain('content="测试 &lt;script&gt; &amp; &quot;引号&quot;"');
    expect(html).toContain('<text>D&amp;M</text>');
  });
});
