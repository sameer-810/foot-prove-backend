// The backend has no screens. Visitors who open it directly are sent to the website.
export const dynamic = "force-dynamic";
export function GET() {
  const site = process.env.APP_ORIGIN;
  return site
    ? Response.redirect(site, 302)
    : new Response("Footprove backend is running.", {
        headers: { "content-type": "text/plain" },
      });
}
