import { isValidCoordinates, json } from "./_utils.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const conditions = [];
  const bindings = [];
  const filters = [
    ["data_inicio", "data_sinistro >=", "date"],
    ["data_fim", "data_sinistro <=", "date"],
    ["vitima", "vitima =", "text"],
    ["status_revisao", "status_revisao =", "text"],
  ];

  for (const [parameter, expression] of filters) {
    const value = url.searchParams.get(parameter);
    if (value) {
      conditions.push(expression.replace(" ", " ").replace(/(>=|<=|=)/, "$1 ?"));
      bindings.push(value);
    }
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await env.DB.prepare(
    `SELECT *, COALESCE(lat_final, lat_auto) AS latitude,
            COALESCE(lon_final, lon_auto) AS longitude
     FROM sinistros ${where} ORDER BY data_sinistro DESC, boat_nro`,
  )
    .bind(...bindings)
    .all();
  const rows = result.results || [];

  if (url.searchParams.get("format") === "geojson") {
    const features = rows
      .filter((row) => isValidCoordinates(row.latitude, row.longitude))
      .map((row) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [Number(row.longitude), Number(row.latitude)] },
        properties: row,
      }));
    return json({ type: "FeatureCollection", features });
  }
  return json(rows);
}
