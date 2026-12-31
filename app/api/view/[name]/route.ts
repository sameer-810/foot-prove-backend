// The frontend's only way to read data: POST /api/view/<screen>.
// It must send the shared INTERNAL_KEY, and the visitor's cookies so the
// view knows who is asking. Browsers never call this directly.
import { createHash, timingSafeEqual } from "node:crypto";
import { views } from "../../../../lib/views";
import { pack, unpack } from "../../../../lib/wire";

export const dynamic = "force-dynamic";
const digest = (v: string) => createHash("sha256").update(v).digest();
function trusted(req: Request) {
  const key = process.env.INTERNAL_KEY || "";
  const sent = req.headers.get("x-internal-key") || "";
  return key.length >= 16 && timingSafeEqual(digest(key), digest(sent));
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  if (!trusted(req)) return new Response(null, { status: 403 });
  const { name } = await params;
  const view = Object.hasOwn(views, name) ? views[name] : undefined;
  if (!view) return new Response(null, { status: 404 });
  let args: Record<string, string | undefined>;
  try {
    args = unpack(await req.text()) || {};
  } catch {
    return new Response(null, { status: 400 });
  }
  const result = await view(args);
  return new Response(pack(result), {
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}
