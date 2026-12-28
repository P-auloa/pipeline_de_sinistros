import {
  buildSessionCookie,
  createSessionToken,
  json,
  sha256Bytes,
  timingSafeEqual,
} from "./_utils.js";

export async function onRequestPost({ request, env }) {
  const adminUser = env?.ADMIN_USER;
  const adminPass = env?.ADMIN_PASS;
  const sessionSecret = env?.SESSION_SECRET;

  if (!adminUser || !adminPass || !sessionSecret) {
    return json(
      { error: "Autenticação não configurada no servidor (defina ADMIN_USER, ADMIN_PASS e SESSION_SECRET)." },
      500,
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "O corpo da solicitação deve ser JSON válido." }, 400);
  }

  const usuario = String(body?.usuario ?? "").trim();
  const senha = String(body?.senha ?? "");
  if (!usuario || !senha) {
    return json({ error: "Informe usuário e senha." }, 400);
  }

  const [userHash, expectedUserHash, passHash, expectedPassHash] = await Promise.all([
    sha256Bytes(usuario),
    sha256Bytes(adminUser),
    sha256Bytes(senha),
    sha256Bytes(adminPass),
  ]);

  const userOk = timingSafeEqual(userHash, expectedUserHash);
  const passOk = timingSafeEqual(passHash, expectedPassHash);
  if (!userOk || !passOk) {
    return json({ error: "Usuário ou senha inválidos." }, 401);
  }

  const token = await createSessionToken(adminUser, sessionSecret);
  return json(
    { ok: true, usuario: adminUser },
    200,
    {
      "Set-Cookie": buildSessionCookie(token, request),
      "Cache-Control": "no-store",
    },
  );
}
