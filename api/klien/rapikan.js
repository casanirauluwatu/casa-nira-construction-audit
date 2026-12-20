// Build stamp 2026-12-20 (photos in groups): Vercel keys a function's cached bundle on this entry
// file, so shared-module fixes only ship when this file changes too.
import { checkKode, rapikan } from "../../kirim-core.mjs";

// Client Report "Send", step 1: Indonesian notes → Claude → tidy English
// (labels, captions, Highlights/Lowlights/Next Steps). See kirim-core.mjs.
export const maxDuration = 60;

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  if (req.method !== "POST") { res.status(405).json({ ok: false, error: "POST only" }); return; }
  const k = checkKode(req.headers["x-klien-kode"]);
  if (!k.ok) { res.status(k.status).json(k); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== "object") { res.status(400).json({ ok: false, error: "JSON body required" }); return; }
  const out = await rapikan(body);
  res.status(out.status).json(out.data);
}
