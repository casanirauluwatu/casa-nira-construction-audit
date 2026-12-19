// Build stamp 2026-12-19: Vercel keys a function's cached bundle on this entry
// file, so shared-module fixes only ship when this file changes too.
import { checkKode, kirim } from "../../kirim-core.mjs";
import { renderPdf } from "../../render-core.mjs";

// Client Report "Send", step 2: the reviewed English report HTML → PDF
// (headless Chromium) → Drive via the batch-export Apps Script. Answers the
// Drive link only, so the PDF size never meets Vercel's response cap.
export const maxDuration = 60;

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  if (req.method !== "POST") { res.status(405).json({ ok: false, error: "POST only" }); return; }
  const k = checkKode(req.headers["x-klien-kode"]);
  if (!k.ok) { res.status(k.status).json(k); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== "object") { res.status(400).json({ ok: false, error: "JSON body required" }); return; }
  const out = await kirim(body, renderPdf);
  res.status(out.status).json(out.data);
}
