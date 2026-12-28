import {
  cleanText,
  geocodeAddress,
  isValidCoordinates,
  json,
  normalizeAddress,
  normalizeDate,
  normalizeTime,
  normalizeVictim,
  requireAuth,
  sanitizeFilename,
} from "./_utils.js";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_ROWS = 1000;

function normalizeRow(input) {
  const boat = cleanText(input?.boat_nro, 100);
  const rawAddress = cleanText(input?.local_raw, 500);
  const date = normalizeDate(input?.data_sinistro);
  const time = normalizeTime(input?.hora_sinistro);
  if (!boat || !rawAddress || !date || !time) {
    throw new Error(`Linha inválida: ${boat || "(sem número BOAT)"} — BOAT, local, data e hora são obrigatórios.`);
  }
  return {
    boat,
    weekday: cleanText(input.dia_da_semana, 30) || null,
    date,
    time,
    technician: cleanText(input.tecnico_responsavel, 200) || null,
    victim: normalizeVictim(input.vitima),
    rawAddress,
    address: normalizeAddress(rawAddress),
  };
}

export async function onRequestPost({ request, env }) {
  const { response: authError } = await requireAuth(request, env);
  if (authError) return authError;

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Envie o arquivo e as linhas usando multipart/form-data." }, 400);
  }

  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return json({ error: "Arquivo PDF não informado." }, 400);
  if (file.size > MAX_FILE_SIZE) return json({ error: "O PDF deve ter no máximo 10 MB." }, 400);
  if (file.type !== "application/pdf" || !file.name.toLowerCase().endsWith(".pdf")) {
    return json({ error: "O arquivo deve ser um PDF com MIME application/pdf." }, 400);
  }

  let inputRows;
  try {
    inputRows = JSON.parse(String(form.get("linhas") || ""));
    if (!Array.isArray(inputRows) || inputRows.length === 0 || inputRows.length > MAX_ROWS) {
      throw new Error(`Informe de 1 a ${MAX_ROWS} linhas.`);
    }
  } catch (error) {
    return json({ error: `Linhas inválidas: ${error.message}` }, 400);
  }

  let rows;
  try {
    rows = inputRows.map(normalizeRow);
  } catch (error) {
    return json({ error: error.message }, 400);
  }
  if (new Set(rows.map((row) => row.boat)).size !== rows.length) {
    return json({ error: "O arquivo contém números BOAT duplicados." }, 400);
  }

  const bytes = await file.arrayBuffer();
  const signature = new Uint8Array(bytes.slice(0, 5));
  if (String.fromCharCode(...signature) !== "%PDF-") {
    return json({ error: "O conteúdo do arquivo não é um PDF válido." }, 400);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const duplicate = await env.DB.prepare("SELECT r2_key FROM arquivos_r2 WHERE hash_sha256 = ?").bind(hash).first();
  if (duplicate) return json({ error: "Este PDF já foi enviado.", r2_key: duplicate.r2_key }, 409);

  const existing = new Set();
  const humanReviewed = new Set();
  for (let offset = 0; offset < rows.length; offset += 900) {
    const part = rows.slice(offset, offset + 900);
    const placeholders = part.map(() => "?").join(",");
    const found = await env.DB.prepare(
      `SELECT boat_nro, revisado_por_humano FROM sinistros WHERE boat_nro IN (${placeholders})`,
    ).bind(...part.map((row) => row.boat)).all();
    for (const record of found.results || []) {
      existing.add(record.boat_nro);
      if (record.revisado_por_humano === 1) humanReviewed.add(record.boat_nro);
    }
  }

  const month = new Date().toISOString().slice(0, 7).replace("-", "/");
  const filename = sanitizeFilename(file.name);
  const key = `pdfs/${month}/${hash.slice(0, 12)}_${filename}`;
  const sender = cleanText(form.get("enviado_por"), 200) || null;
  const geocoding = { cache_hits: 0, falhas: 0 };

  const geocodedRows = [];
  for (const row of rows) {
    try {
      const { result, cacheHit } = await geocodeAddress(env.DB, row.address, env);
      if (cacheHit) geocoding.cache_hits++;
      const hasCoords = isValidCoordinates(result?.lat, result?.lon);
      geocodedRows.push({
        ...row,
        cacheHit,
        geo: {
          lat: hasCoords ? Number(result.lat) : null,
          lon: hasCoords ? Number(result.lon) : null,
          precision: hasCoords ? (result.precision ?? null) : null,
          provider: result?.provider ?? "NOT_FOUND",
        },
        status: hasCoords ? "pendente" : "sem_localizacao",
      });
    } catch {
      geocoding.falhas++;
      geocodedRows.push({
        ...row,
        cacheHit: false,
        geo: { lat: null, lon: null, precision: null, provider: "ERROR" },
        status: "sem_localizacao",
      });
    }
  }

  await env.BUCKET.put(key, bytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { sha256: hash, arquivo_nome: filename },
  });

  const statements = [
    env.DB.prepare(
      `INSERT INTO arquivos_r2 (r2_key, arquivo_nome, hash_sha256, tamanho_bytes, qtd_linhas, enviado_por)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(key, filename, hash, file.size, rows.length, sender),
    ...geocodedRows.map((row) =>
      env.DB.prepare(
        `INSERT INTO sinistros (
           boat_nro, dia_da_semana, data_sinistro, hora_sinistro, tecnico_responsavel, vitima,
           local_raw, local_normalizado, lat_auto, lon_auto, precisao_auto, geocoding_provider,
           lat_final, lon_final, status_revisao, revisado_por_humano, arquivo_origem
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(boat_nro) DO UPDATE SET
           dia_da_semana = excluded.dia_da_semana,
           data_sinistro = excluded.data_sinistro,
           hora_sinistro = excluded.hora_sinistro,
           tecnico_responsavel = excluded.tecnico_responsavel,
           vitima = excluded.vitima,
           local_raw = excluded.local_raw,
           local_normalizado = excluded.local_normalizado,
           lat_auto = excluded.lat_auto,
           lon_auto = excluded.lon_auto,
           precisao_auto = excluded.precisao_auto,
           geocoding_provider = excluded.geocoding_provider,
           lat_final = CASE WHEN sinistros.revisado_por_humano = 1 THEN sinistros.lat_final ELSE excluded.lat_final END,
           lon_final = CASE WHEN sinistros.revisado_por_humano = 1 THEN sinistros.lon_final ELSE excluded.lon_final END,
           status_revisao = CASE WHEN sinistros.revisado_por_humano = 1 THEN sinistros.status_revisao ELSE excluded.status_revisao END,
           arquivo_origem = excluded.arquivo_origem,
           atualizado_em = datetime('now')`,
      ).bind(
        row.boat, row.weekday, row.date, row.time, row.technician, row.victim,
        row.rawAddress, row.address, row.geo.lat, row.geo.lon, row.geo.precision,
        row.geo.provider, row.geo.lat, row.geo.lon, row.status, key,
      ),
    ),
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    const committed = await env.DB.prepare("SELECT hash_sha256 FROM arquivos_r2 WHERE hash_sha256 = ?").bind(hash).first();
    if (!committed) await env.BUCKET.delete(key);
    throw error;
  }

  const protectedRows = rows.filter((row) => humanReviewed.has(row.boat)).length;
  const existingRows = rows.filter((row) => existing.has(row.boat)).length;
  return json(
    {
      mensagem: "PDF arquivado e linhas processadas.",
      r2_key: key,
      hash_sha256: hash,
      qtd_linhas: rows.length,
      qtd_inserida: rows.length - existingRows,
      qtd_atualizada: existingRows - protectedRows,
      qtd_existente: existingRows,
      qtd_protegida_revisao_humana: protectedRows,
      cache_hits: geocoding.cache_hits,
      falhas_geocodificacao: geocoding.falhas,
      detalhes_geocodificacao: geocodedRows.map((row) => ({
        boat_nro: row.boat,
        local_normalizado: row.address,
        provider: row.geo.provider,
        precisao: row.geo.precision,
        status: humanReviewed.has(row.boat) ? "protegido_revisao_humana" : row.status,
        cache_hit: row.cacheHit,
        lat: row.geo.lat,
        lon: row.geo.lon,
      })),
    },
    201,
  );
}
