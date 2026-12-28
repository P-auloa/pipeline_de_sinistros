import { geocodeAddress, json, normalizeAddress } from "./_utils.js";

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "O corpo da solicitação deve ser JSON válido." }, 400);
  }
  const address = normalizeAddress(body.local_normalizado || body.local || "");
  if (address.length < 8) return json({ error: "Informe um endereço para geocodificar." }, 400);

  try {
    const { result, cacheHit } = await geocodeAddress(env.DB, address, env);
    return json({ local_normalizado: address, ...result, cache_hit: cacheHit });
  } catch (error) {
    return json({ error: "Falha ao consultar o serviço de geocodificação.", detalhe: error.message }, 502);
  }
}
