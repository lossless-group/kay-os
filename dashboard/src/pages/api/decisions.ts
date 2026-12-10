import type { APIRoute } from "astro";
import { listDecisions, saveDecision } from "../../lib/contacts";

export const prerender = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const GET: APIRoute = () => json(listDecisions());

export const POST: APIRoute = async ({ request }) => {
  // Same-origin only: the server listens on 127.0.0.1, and this stops another site in the browser from posting here.
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: "cross-origin" }, 403);
  try {
    return json(saveDecision(await request.json()));
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
};
