const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const SESSION_COOKIE_NAME = "sinistros_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

const SANTAREM_BBOX = "-2.60,-55.00,-2.35,-54.55"; // south, west, north, east
const SANTAREM_BOUNDS = { south: -2.6, west: -55.0, north: -2.35, east: -54.55 };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value ?? "")));
  return new Uint8Array(digest);
}

async function importSessionKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createSessionToken(username, secret, ttlSeconds = SESSION_TTL_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: username, iat: now, exp: now + ttlSeconds };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importSessionKey(secret);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64)));
  return `${payloadB64}.${bytesToBase64Url(signature)}`;
}

function getCookie(request, name) {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function buildSessionCookie(token, request, maxAge = SESSION_TTL_SECONDS) {
  const isHttps = new URL(request.url).protocol === "https:";
  const attrs = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearSessionCookie(request) {
  return buildSessionCookie("", request, 0);
}

export async function verifySession(request, env) {
  const secret = env?.SESSION_SECRET;
  if (!secret || typeof secret !== "string") return null;

  const token = getCookie(request, SESSION_COOKIE_NAME);
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  try {
    const [payloadB64, sigB64] = parts;
    const key = await importSessionKey(secret);
    const sigBytes = base64UrlToBytes(sigB64);
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(payloadB64));
    if (!valid) return null;

    const payload = JSON.parse(decoder.decode(base64UrlToBytes(payloadB64)));
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload?.sub !== "string" || !payload.sub) return null;
    if (typeof payload?.exp !== "number" || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function requireAuth(request, env) {
  const session = await verifySession(request, env);
  if (!session) {
    return { session: null, response: json({ error: "Não autenticado." }, 401) };
  }
  return { session, response: null };
}

export function isValidCoordinates(lat, lon) {
  if (lat === null || lat === undefined || lat === "") return false;
  if (lon === null || lon === undefined || lon === "") return false;
  const nLat = Number(lat);
  const nLon = Number(lon);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLon) &&
    !(nLat === 0 && nLon === 0) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLon >= -180 &&
    nLon <= 180
  );
}

export function cleanText(value, maxLength = 500) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function normalizeAddress(value) {
  let address = cleanText(value)
    // Corrige homoglifos gregos presentes no PDF (ex.: "Αν." -> "Av.")
    .replace(/\u0391/g, "A")
    .replace(/\u03B1/g, "a")
    .replace(/\u03BD/g, "v")
    .replace(/\bAV(?:\.|\b)/gi, "Avenida")
    .replace(/\bTV(?:\.|\b)/gi, "Travessa")
    .replace(/\bR(?:\.|\b)(?=\s)/gi, "Rua")
    .replace(/\bROD(?:\.|\b)/gi, "Rodovia")
    .replace(/\bAL(?:\.|\b)/gi, "Alameda")
    .replace(/\bESQ\.?(?:\s+COM)?(?=\s|$)|\bC\/(?=\s|$)/gi, "cruzamento")
    .replace(/\s*[–—-]\s*com\s+/gi, " cruzamento ")
    .replace(/\s*&\s*/g, " cruzamento ")
    .replace(/(?:\bcruzamento\b\s*){2,}/gi, "cruzamento ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

  if (!address) return "";
  if (!/santar[eé]m\s*,?\s*pa\b/i.test(address)) {
    address = `${address}, Santarém, PA, Brasil`;
  } else if (!/brasil\b/i.test(address)) {
    address = `${address}, Brasil`;
  }
  return address;
}

export function parseIntersection(address) {
  const withoutSuffix = cleanText(address)
    .replace(/,\s*santar[eé]m(?:\s*,\s*pa)?(?:\s*,\s*brasil)?\s*$/i, "")
    .replace(/,\s*brasil\s*$/i, "")
    .trim();

  if (!/\bcruzamento\b/i.test(withoutSuffix)) return null;
  const parts = withoutSuffix.split(/\s+cruzamento(?:\s+com)?\s+/i);
  if (parts.length < 2) return null;

  const ruaA = cleanText(parts[0].replace(/^[,;\s-]+|[,;\s-]+$/g, ""), 200);
  const ruaB = cleanText(parts[1].split(",")[0].replace(/^[,;\s-]+|[,;\s-]+$/g, ""), 200);
  if (!ruaA || !ruaB) return null;

  return [ruaA, ruaB];
}

export function normalizeVictim(value) {
  const text = cleanText(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (["nao", "sim_nao_fatal", "sim_fatal", "nao_informado"].includes(text)) return text;
  if (/nao fatal|sem obito|sobreviv/.test(text)) return "sim_nao_fatal";
  if (/fatal|obito|morte/.test(text)) return "sim_fatal";
  if (/^(?:n|nao)$|sem vitima|nenhuma/.test(text)) return "nao";
  if (/^(?:s|sim)$|com vitima|lesion/.test(text)) return "sim_nao_fatal";
  return "nao_informado";
}

export function normalizeDate(value) {
  const text = cleanText(value);
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const iso = dmy
    ? `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`
    : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso ? "" : iso;
}

export function normalizeTime(value) {
  const match = cleanText(value).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] || 0) > 59) return "";
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

export function sanitizeFilename(value) {
  const base = cleanText(value, 180)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[_\.]+|[_\.]+$/g, "")
    .replace(/\.pdf$/i, "");
  return `${base || "sinistros"}.pdf`;
}

const STREET_PREFIX_RE = /^(?:avenida|av\.?|travessa|tv\.?|rua|r\.?|rodovia|rod\.?|alameda|al\.?|estrada|est\.?|passagem|pass\.?|largo|pra[cç]a)\s+/i;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toAccentInsensitiveRegex(text) {
  return escapeRegex(text)
    .replace(/[aáàâã]/gi, "[aáàâãÁÀÂÃ]")
    .replace(/[eéèê]/gi, "[eéèêÉÈÊ]")
    .replace(/[iíìî]/gi, "[iíìîÍÌÎ]")
    .replace(/[oóòôõ]/gi, "[oóòôõÓÒÔÕ]")
    .replace(/[uúùû]/gi, "[uúùûÚÙÛ]")
    .replace(/[cç]/gi, "[cçÇ]");
}

function buildOverpassStreetRegex(streetName) {
  const cleaned = cleanText(streetName, 200);
  const withoutPrefix = cleaned.replace(STREET_PREFIX_RE, "").trim();
  const core = withoutPrefix.length >= 3 ? withoutPrefix : cleaned;
  return toAccentInsensitiveRegex(core).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function geocodeOverpassIntersection(ruaA, ruaB) {
  const patternA = buildOverpassStreetRegex(ruaA);
  const patternB = buildOverpassStreetRegex(ruaB);
  const query = [
    "[out:json][timeout:10];",
    `way["highway"]["name"~"${patternA}",i](${SANTAREM_BBOX})->.a;`,
    `way["highway"]["name"~"${patternB}",i](${SANTAREM_BBOX})->.b;`,
    "node(w.a)(w.b);",
    "out center 10;",
  ].join("\n");

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": "sinistros-online/1.0 (BOAT traffic incident geocoding)",
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Overpass API respondeu HTTP ${response.status}`);
    const data = await response.json();
    const nodes = (data.elements || []).filter((el) => {
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      return (
        isValidCoordinates(lat, lon) &&
        Number(lat) >= SANTAREM_BOUNDS.south &&
        Number(lat) <= SANTAREM_BOUNDS.north &&
        Number(lon) >= SANTAREM_BOUNDS.west &&
        Number(lon) <= SANTAREM_BOUNDS.east
      );
    });
    if (!nodes.length) return null;

    const sumLat = nodes.reduce((acc, el) => acc + Number(el.lat ?? el.center.lat), 0);
    const sumLon = nodes.reduce((acc, el) => acc + Number(el.lon ?? el.center.lon), 0);
    return {
      lat: Number((sumLat / nodes.length).toFixed(7)),
      lon: Number((sumLon / nodes.length).toFixed(7)),
      formatted: `${ruaA} & ${ruaB}, Santarém, PA, Brasil`,
      precision: "INTERSECTION",
      provider: "overpass",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

let lastNominatimRequest = 0;

async function geocodeNominatim(queryAddress) {
  const wait = Math.max(0, 1100 - (Date.now() - lastNominatimRequest));
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  lastNominatimRequest = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", queryAddress);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, {
    headers: { "User-Agent": "sinistros-online/1.0 (BOAT traffic incident geocoding)" },
  });
  if (!response.ok) throw new Error(`Nominatim respondeu HTTP ${response.status}`);
  const results = await response.json();
  const first = results?.[0];
  if (!first || !isValidCoordinates(first.lat, first.lon)) {
    return { lat: null, lon: null, formatted: null, precision: null, provider: "NOT_FOUND" };
  }
  return {
    lat: Number(first.lat),
    lon: Number(first.lon),
    formatted: first.display_name,
    precision: first.type || "address",
    provider: "nominatim",
  };
}

async function geocodeRemote(address, env) {
  const intersection = parseIntersection(address);
  const googleAddress = intersection
    ? `${intersection[0]} & ${intersection[1]}, Santarém, PA, Brasil`
    : address;
  const failures = [];

  if (env.GOOGLE_MAPS_API_KEY) {
    try {
      const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
      url.searchParams.set("address", googleAddress);
      url.searchParams.set("key", env.GOOGLE_MAPS_API_KEY);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Google Geocoding respondeu HTTP ${response.status}`);
      const result = await response.json();
      if (result.status === "OK" && result.results?.[0]) {
        const match = result.results[0];
        const lat = match.geometry?.location?.lat;
        const lon = match.geometry?.location?.lng;
        if (isValidCoordinates(lat, lon)) {
          return {
            lat: Number(lat),
            lon: Number(lon),
            formatted: match.formatted_address,
            precision: match.geometry.location_type,
            provider: "google",
          };
        }
      }
      if (result.status !== "ZERO_RESULTS" && result.status !== "OK") {
        throw new Error(`Google Geocoding: ${result.status}`);
      }
    } catch (error) {
      failures.push(error.message);
    }
  }

  if (intersection) {
    try {
      const overpassResult = await geocodeOverpassIntersection(intersection[0], intersection[1]);
      if (overpassResult) return overpassResult;
    } catch (error) {
      failures.push(error.message);
    }
  }

  try {
    return await geocodeNominatim(googleAddress);
  } catch (error) {
    failures.push(error.message);
    throw new Error(failures.join("; "));
  }
}

export async function geocodeAddress(db, address, env) {
  const cached = await db
    .prepare("SELECT lat, lon, endereco_formatado, precisao, provider FROM cache_geocoding WHERE local_normalizado = ?")
    .bind(address)
    .first();
  if (cached) {
    const valid = isValidCoordinates(cached.lat, cached.lon);
    return {
      result: {
        lat: valid ? Number(cached.lat) : null,
        lon: valid ? Number(cached.lon) : null,
        formatted: cached.endereco_formatado,
        precision: cached.precisao,
        provider: cached.provider,
      },
      cacheHit: true,
    };
  }

  const result = await geocodeRemote(address, env);
  const valid = isValidCoordinates(result.lat, result.lon);
  const normalizedResult = {
    ...result,
    lat: valid ? Number(result.lat) : null,
    lon: valid ? Number(result.lon) : null,
  };
  await db
    .prepare(
      `INSERT INTO cache_geocoding
       (local_normalizado, lat, lon, endereco_formatado, precisao, provider, consultado_em)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(local_normalizado) DO NOTHING`,
    )
    .bind(
      address,
      normalizedResult.lat,
      normalizedResult.lon,
      normalizedResult.formatted,
      normalizedResult.precision,
      normalizedResult.provider,
    )
    .run();
  return { result: normalizedResult, cacheHit: false };
}
