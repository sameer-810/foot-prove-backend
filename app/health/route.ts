// A tiny page for uptime checks. It does not touch the database.
export const dynamic = "force-dynamic";
export function GET() {
  return new Response("OK", {
    headers: { "content-type": "text/plain", "cache-control": "no-store" },
  });
}
