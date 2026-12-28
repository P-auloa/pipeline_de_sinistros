import { json, requireAuth } from "./_utils.js";

const R2_DELETE_BATCH_SIZE = 1000;

async function collectR2Keys(env) {
  const keys = new Set();

  const dbFiles = await env.DB.prepare("SELECT r2_key FROM arquivos_r2").all();
  for (const row of dbFiles.results || []) {
    if (row?.r2_key) keys.add(row.r2_key);
  }

  if (typeof env.BUCKET?.list === "function") {
    let cursor;
    do {
      const listing = await env.BUCKET.list(cursor ? { prefix: "pdfs/", cursor } : { prefix: "pdfs/" });
      for (const obj of listing.objects || []) {
        if (obj?.key) keys.add(obj.key);
      }
      cursor = listing.truncated ? listing.cursor : undefined;
    } while (cursor);
  }

  return [...keys];
}

export async function onRequestPost({ request, env }) {
  const { response: authError } = await requireAuth(request, env);
  if (authError) return authError;

  let body;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (body?.confirmar !== true) {
    return json({ error: "Confirmação explícita obrigatória (confirmar: true)." }, 400);
  }

  const r2Keys = await collectR2Keys(env);

  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM log_revisoes"),
    env.DB.prepare("DELETE FROM sinistros"),
    env.DB.prepare("DELETE FROM arquivos_r2"),
    env.DB.prepare("DELETE FROM cache_geocoding"),
  ]);

  let objetosRemovidos = 0;
  for (let offset = 0; offset < r2Keys.length; offset += R2_DELETE_BATCH_SIZE) {
    const chunk = r2Keys.slice(offset, offset + R2_DELETE_BATCH_SIZE);
    await env.BUCKET.delete(chunk);
    objetosRemovidos += chunk.length;
  }

  return json({
    mensagem: "Todos os dados foram limpos com sucesso.",
    removidos: {
      log_revisoes: results[0]?.meta?.changes ?? 0,
      sinistros: results[1]?.meta?.changes ?? 0,
      arquivos_r2: results[2]?.meta?.changes ?? 0,
      cache_geocoding: results[3]?.meta?.changes ?? 0,
      objetos_r2: objetosRemovidos,
    },
  });
}
