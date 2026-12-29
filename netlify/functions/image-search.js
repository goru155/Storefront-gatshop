/**
 * Optional Netlify Serverless Function: Generic Product Image Search Proxy (Pexels)
 *
 * Keeps PEXELS_API_KEY strictly on the server. Never exposed to frontend bundles.
 * Returns normalized HTTPS-only image candidates with attribution and license metadata.
 *
 * Env vars (server-only):
 *   PEXELS_API_KEY — Optional. If missing, returns 503 so frontend degrades gracefully.
 */

const PEXELS_ENDPOINT = "https://api.pexels.com/v1/search";
const MAX_PER_PAGE = 8;
const REQUEST_TIMEOUT_MS = 8000;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 30;

const ipBuckets = new Map();

function checkRateLimit(clientIp) {
  const key = clientIp || "unknown";
  const now = Date.now();
  const entry = ipBuckets.get(key);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    ipBuckets.set(key, { windowStart: now, count: 1 });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

function isSafeHttpsUrl(raw) {
  try {
    const parsed = new URL(String(raw || ""));
    return parsed.protocol === "https:" && parsed.hostname.endsWith("pexels.com");
  } catch {
    return false;
  }
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=300",
  };

  if (event.httpMethod !== "GET") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  }

  const apiKey = process.env.PEXELS_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    return {
      statusCode: 503,
      headers,
      body: JSON.stringify({
        error: "Generic image search provider is not configured.",
        results: [],
      }),
    };
  }

  const clientIp =
    event.headers?.["x-nf-client-connection-ip"] ||
    event.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() ||
    "unknown";

  if (!checkRateLimit(clientIp)) {
    return {
      statusCode: 429,
      headers,
      body: JSON.stringify({ error: "Rate limit exceeded. Please try again later." }),
    };
  }

  const rawQuery = String(event.queryStringParameters?.q || "").trim();
  if (rawQuery.length < 2 || rawQuery.length > 120) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Query parameter 'q' must be 2–120 characters." }),
    };
  }

  const requestedPerPage = Number(event.queryStringParameters?.per_page) || 6;
  const perPage = Math.max(1, Math.min(MAX_PER_PAGE, requestedPerPage));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const url = `${PEXELS_ENDPOINT}?query=${encodeURIComponent(rawQuery)}&per_page=${perPage}`;
    const response = await fetch(url, {
      headers: {
        Authorization: apiKey.trim(),
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (response.status === 429) {
      return {
        statusCode: 429,
        headers,
        body: JSON.stringify({ error: "Pexels API rate limit reached." }),
      };
    }

    if (!response.ok) {
      return {
        statusCode: 502,
        headers,
        body: JSON.stringify({ error: `Upstream provider returned HTTP ${response.status}.` }),
      };
    }

    const payload = await response.json();
    const photos = Array.isArray(payload?.photos) ? payload.photos : [];

    const results = photos
      .filter(photo => isSafeHttpsUrl(photo?.src?.medium || photo?.src?.large))
      .map(photo => ({
        id: String(photo.id),
        sourceLabel: "Pexels",
        title: photo.alt || rawQuery,
        imageUrl: photo.src.large || photo.src.medium,
        thumbnailUrl: photo.src.medium || photo.src.small || photo.src.large,
        sourceUrl: isSafeHttpsUrl(photo.url) ? photo.url : "https://www.pexels.com",
        attribution: photo.photographer ? `Photo by ${photo.photographer} on Pexels` : "Photo on Pexels",
        license: "Pexels License",
      }));

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ results }),
    };
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return {
      statusCode: isTimeout ? 504 : 500,
      headers,
      body: JSON.stringify({
        error: isTimeout ? "Upstream image search timed out." : "Failed to fetch generic images.",
      }),
    };
  } finally {
    clearTimeout(timeout);
  }
}
