import { clearSessionCookie, json } from "./_utils.js";

export async function onRequestPost({ request }) {
  return json(
    { ok: true },
    200,
    {
      "Set-Cookie": clearSessionCookie(request),
      "Cache-Control": "no-store",
    },
  );
}
