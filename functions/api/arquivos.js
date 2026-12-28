import { json, requireAuth } from "./_utils.js";

export async function onRequestGet({ request, env }) {
  const { response: authError } = await requireAuth(request, env);
  if (authError) return authError;

  const key = new URL(request.url).searchParams.get("key");
  if (!key) {
    const result = await env.DB.prepare(
      `SELECT r2_key, arquivo_nome, tamanho_bytes, qtd_linhas, enviado_por, enviado_em
       FROM arquivos_r2 ORDER BY enviado_em DESC`,
    ).all();
    return json(result.results || []);
  }

  if (!key.startsWith("pdfs/") || key.includes("..")) return json({ error: "Chave R2 inválida." }, 400);
  const metadata = await env.DB.prepare("SELECT arquivo_nome FROM arquivos_r2 WHERE r2_key = ?").bind(key).first();
  if (!metadata) return json({ error: "Arquivo não encontrado." }, 404);
  const object = await env.BUCKET.get(key);
  if (!object) return json({ error: "Arquivo não encontrado no armazenamento." }, 404);

  const safeFilename = encodeURIComponent(metadata.arquivo_nome).replace(/['()]/g, escape);
  return new Response(object.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(object.size),
      "Content-Disposition": `inline; filename*=UTF-8''${safeFilename}`,
      "Cache-Control": "private, no-store",
    },
  });
}
