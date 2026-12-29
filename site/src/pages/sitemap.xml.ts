import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const pages = ['/', '/lab/', '/about/', '/book/', '/how/', '/list/', '/map/', '/paper/'];
  const urls = pages.map(path => `<url><loc>${new URL(path, site)}</loc></url>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, { headers: { 'Content-Type': 'application/xml' } });
};
