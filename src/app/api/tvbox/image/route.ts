import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

const IMAGE_PROXY_TIMEOUT_MS = 8000;
const IMAGE_CACHE_SECONDS = 15720000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

const ALLOWED_IMAGE_HOSTS = new Set([
  'img.doubanio.cmliussss.net',
  'img.doubanio.cmliussss.com',
]);

function isAllowedDoubanImageUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return (
    host === 'doubanio.com' ||
    host.endsWith('.doubanio.com') ||
    ALLOWED_IMAGE_HOSTS.has(host)
  );
}

async function fetchDoubanImage(
  url: URL,
  signal: AbortSignal,
  redirectCount = 0,
): Promise<Response> {
  if (redirectCount > 3) {
    throw new Error('Too many redirects');
  }

  const response = await fetch(url.toString(), {
    signal,
    redirect: 'manual',
    headers: {
      Referer: 'https://movie.douban.com/',
      'User-Agent': USER_AGENT,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
  });

  if (
    response.status >= 300 &&
    response.status < 400 &&
    response.headers.has('location')
  ) {
    const nextUrl = new URL(response.headers.get('location') || '', url);
    if (!isAllowedDoubanImageUrl(nextUrl)) {
      throw new Error('Redirect target host is not allowed');
    }
    return fetchDoubanImage(nextUrl, signal, redirectCount + 1);
  }

  return response;
}

export async function GET(request: NextRequest) {
  const imageUrl = request.nextUrl.searchParams.get('url')?.trim();
  if (!imageUrl) {
    return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    return NextResponse.json({ error: 'Invalid image URL' }, { status: 400 });
  }

  if (!isAllowedDoubanImageUrl(parsedUrl)) {
    return NextResponse.json(
      { error: 'Only Douban image hosts are allowed' },
      { status: 403 },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), IMAGE_PROXY_TIMEOUT_MS);

  try {
    const upstream = await fetchDoubanImage(parsedUrl, controller.signal);
    if (!upstream.ok || !upstream.body) {
      return NextResponse.json(
        { error: 'Upstream image request failed', status: upstream.status },
        { status: upstream.status || 502 },
      );
    }

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return NextResponse.json(
        { error: 'Upstream response is not an image' },
        { status: 415 },
      );
    }

    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set(
      'Cache-Control',
      `public, max-age=${IMAGE_CACHE_SECONDS}, s-maxage=${IMAGE_CACHE_SECONDS}, immutable`,
    );
    headers.set('CDN-Cache-Control', `public, s-maxage=${IMAGE_CACHE_SECONDS}`);
    headers.set(
      'Vercel-CDN-Cache-Control',
      `public, s-maxage=${IMAGE_CACHE_SECONDS}`,
    );

    return new Response(upstream.body, {
      status: 200,
      headers,
    });
  } catch (error) {
    const aborted =
      error instanceof DOMException && error.name === 'AbortError';
    return NextResponse.json(
      { error: aborted ? 'Image proxy timeout' : 'Error fetching image' },
      { status: aborted ? 504 : 502 },
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
