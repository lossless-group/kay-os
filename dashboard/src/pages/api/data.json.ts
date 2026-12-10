import type { APIRoute } from "astro";
import { dataJson } from "../../lib/contacts";

export const prerender = false;

export const GET: APIRoute = () => {
  try {
    return new Response(dataJson(), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return new Response(JSON.stringify({ error: "No data yet. Run: python3 contacts/rebuild.py" }), { status: 503 });
  }
};
