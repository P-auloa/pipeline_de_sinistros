export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export function cleanText(value, maxLength = 500) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function normalizeAddress(value) {
  let address = cleanText(value)
    .replace(/\bAV(?:\.|\b)/gi, "Avenida")
    .replace(/\bTV(?:\.|\b)/gi, "Travessa")
    .replace(/\bR\.(?=\s)/gi, "Rua")
    .replace(/\bROD(?:\.|\b)/gi, "Rodovia")
    .replace(/\bAL(?:\.|\b)/gi, "Alameda")
    .replace(/\bESQ\.?(?=\s|$)|\bC\/(?=\s|$)/gi, "&")
    .replace(/\s*[–—-]\s*com\s+/gi, " & ")
    .replace(/\s*&\s*/g, " & ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

  if (!/santar[eé]m\s*,?\s*pa\b/i.test(address)) {
    address = `${address}, Santarém, PA, Brasil`;
  } else if (!/brasil\b/i.test(address)) {
    address = `${address}, Brasil`;
  }
  return address;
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

let lastNominatimRequest = 0;

async function geocodeRemote(address, env) {
  let googleFailure;
  if (env.GOOGLE_MAPS_API_KEY) {
    try {
      const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
      url.searchParams.set("address", address);
      url.searchParams.set("key", env.GOOGLE_MAPS_API_KEY);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Google Geocoding respondeu HTTP ${response.status}`);
      const result = await response.json();
      if (result.status === "OK" && result.results?.[0]) {
        const match = result.results[0];
        return {
          lat: match.geometry.location.lat,
          lon: match.geometry.location.lng,
          formatted: match.formatted_address,
          precision: match.geometry.location_type,
          provider: "google",
        };
      }
      if (result.status !== "ZERO_RESULTS") throw new Error(`Google Geocoding: ${result.status}`);
    } catch (error) {
      googleFailure = error;
    }
  }

  const wait = Math.max(0, 1100 - (Date.now() - lastNominatimRequest));
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  lastNominatimRequest = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", address);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, {
    headers: { "User-Agent": "sinistros-online/1.0 (BOAT traffic incident geocoding)" },
  });
  if (!response.ok) {
    const fallbackFailure = new Error(`Nominatim respondeu HTTP ${response.status}`);
    if (googleFailure) throw new Error(`${googleFailure.message}; ${fallbackFailure.message}`);
    throw fallbackFailure;
  }
  const results = await response.json();
  if (!results[0]) return { lat: null, lon: null, formatted: null, precision: null, provider: "NOT_FOUND" };
  return {
    lat: Number(results[0].lat),
    lon: Number(results[0].lon),
    formatted: results[0].display_name,
    precision: results[0].type || "address",
    provider: "nominatim",
  };
}

export async function geocodeAddress(db, address, env) {
  const cached = await db
    .prepare("SELECT lat, lon, endereco_formatado, precisao, provider FROM cache_geocoding WHERE local_normalizado = ?")
    .bind(address)
    .first();
  if (cached) {
    return {
      result: {
        lat: cached.lat,
        lon: cached.lon,
        formatted: cached.endereco_formatado,
        precision: cached.precisao,
        provider: cached.provider,
      },
      cacheHit: true,
    };
  }

  const result = await geocodeRemote(address, env);
  await db
    .prepare(
      `INSERT INTO cache_geocoding
       (local_normalizado, lat, lon, endereco_formatado, precisao, provider, consultado_em)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(local_normalizado) DO NOTHING`,
    )
    .bind(address, result.lat, result.lon, result.formatted, result.precision, result.provider)
    .run();
  return { result, cacheHit: false };
}
