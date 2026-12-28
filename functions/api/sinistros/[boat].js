import { json } from "../_utils.js";

export async function onRequestPatch({ request, env, params }) {
  const boat = String(params.boat || "").trim();
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "O corpo da solicitação deve ser JSON válido." }, 400);
  }

  const lat = Number(body.lat_final);
  const lon = Number(body.lon_final);
  const reviewer = String(body.revisado_por || "").trim().slice(0, 200);
  const note = String(body.observacao_revisao || "").trim().slice(0, 2000);
  if (!boat || !reviewer || !Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lon) || lon < -180 || lon > 180) {
    return json({ error: "Informe revisor e coordenadas válidas (latitude -90..90, longitude -180..180)." }, 400);
  }

  const exists = await env.DB.prepare("SELECT boat_nro FROM sinistros WHERE boat_nro = ?").bind(boat).first();
  if (!exists) return json({ error: "Sinistro não encontrado." }, 404);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO log_revisoes (boat_nro, lat_anterior, lon_anterior, lat_nova, lon_nova, revisado_por)
       SELECT boat_nro, lat_final, lon_final, ?, ?, ? FROM sinistros WHERE boat_nro = ?`,
    ).bind(lat, lon, reviewer, boat),
    env.DB.prepare(
      `UPDATE sinistros SET lat_final = ?, lon_final = ?, observacao_revisao = ?,
       revisado_por = ?, revisado_por_humano = 1, status_revisao = 'aprovado',
       revisado_em = datetime('now'), atualizado_em = datetime('now') WHERE boat_nro = ?`,
    ).bind(lat, lon, note, reviewer, boat),
  ]);

  return json({ boat_nro: boat, lat_final: lat, lon_final: lon, status_revisao: "aprovado" });
}
