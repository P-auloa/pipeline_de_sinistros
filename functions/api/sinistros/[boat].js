import { isValidCoordinates, json, requireAuth } from "../_utils.js";

export async function onRequestPatch({ request, env, params }) {
  const { response: authError } = await requireAuth(request, env);
  if (authError) return authError;

  const boat = String(params.boat || "").trim();
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "O corpo da solicitação deve ser JSON válido." }, 400);
  }

  const lat = body.lat_final;
  const lon = body.lon_final;
  const reviewer = String(body.revisado_por || "").trim().slice(0, 200);
  const note = String(body.observacao_revisao || "").trim().slice(0, 2000);
  if (!boat || !reviewer || !isValidCoordinates(lat, lon)) {
    return json({ error: "Informe revisor e coordenadas válidas (latitude -90..90, longitude -180..180, exceto 0, 0)." }, 400);
  }
  const latNum = Number(lat);
  const lonNum = Number(lon);

  const exists = await env.DB.prepare("SELECT boat_nro FROM sinistros WHERE boat_nro = ?").bind(boat).first();
  if (!exists) return json({ error: "Sinistro não encontrado." }, 404);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO log_revisoes (boat_nro, lat_anterior, lon_anterior, lat_nova, lon_nova, revisado_por)
       SELECT boat_nro, lat_final, lon_final, ?, ?, ? FROM sinistros WHERE boat_nro = ?`,
    ).bind(latNum, lonNum, reviewer, boat),
    env.DB.prepare(
      `UPDATE sinistros SET lat_final = ?, lon_final = ?, observacao_revisao = ?,
       revisado_por = ?, revisado_por_humano = 1, status_revisao = 'aprovado',
       revisado_em = datetime('now'), atualizado_em = datetime('now') WHERE boat_nro = ?`,
    ).bind(latNum, lonNum, note, reviewer, boat),
  ]);

  return json({ boat_nro: boat, lat_final: latNum, lon_final: lonNum, status_revisao: "aprovado" });
}
