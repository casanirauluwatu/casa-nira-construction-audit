// Zero-dependency server for the Casa Nira report page (Construction Audit +
// Laporan Harian tabs). Serves everything in public/ plus two JSON endpoints:
// /api/construction/audit and /api/daily/report. Construction data moves
// ~weekly and labour once a day, so both are cached in memory (CACHE_TTL_MIN,
// default 360 = 6h); `?fresh=1` (the Refresh button) recomputes. No auth.
// Node 18+ only.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize } from "node:path";
import { auditAll, feedsFromEnv } from "./audit-core.mjs";
import { getDaily, getPhotos, getAreaPhotos } from "./daily-core.mjs";
import { getWeather } from "./weather-core.mjs";
import { handleBatch } from "./batch-core.mjs";

const PORT = Number(process.env.PORT || 3000);
const STALE_DAYS = Number(process.env.STALE_DAYS || 10);
const TTL_MS = Number(process.env.CACHE_TTL_MIN || 360) * 60000;
const __dir = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dir, "public");
const CACHE = new Map(); // key -> { at, body }

const TYPES = {
  ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".json": "application/json", ".css": "text/css", ".js": "text/javascript",
};

// Serve a cached JSON endpoint. compute() runs on miss (or when ?fresh is set).
// ttlFor(data) may shorten the hold for an answer that is still changing.
async function serveJson(res, key, fresh, compute, ttlFor = null) {
  if (!fresh) {
    const hit = CACHE.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) {
      res.writeHead(200, { "content-type": "application/json", "cache-control": `public, max-age=${Math.floor(hit.ttl / 1000)}`, "x-cache": "HIT" }).end(hit.body);
      return;
    }
  }
  const data = await compute();
  const ttl = ttlFor ? ttlFor(data) : TTL_MS;
  const body = JSON.stringify(data);
  if (!fresh) CACHE.set(key, { at: Date.now(), body, ttl });
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": fresh ? "no-store" : `public, max-age=${Math.floor(ttl / 1000)}`,
    "x-cache": fresh ? "BYPASS" : "MISS",
  }).end(body);
}

// Site time is WITA (UTC+8, no DST) — the clock the Drive day folders are named in.
const todayWita = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

// Photos keep arriving through the day, and an empty answer usually means "not
// uploaded yet" — hold those for a minute, not six hours.
function photoTtl(date, data) {
  const shots = Object.values(data?.counts || {}).reduce((a, b) => a + (b || 0), 0);
  return data?.ok && shots > 0 && date < todayWita() ? TTL_MS : 60000;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400).end("bad request");
    return;
  }
  const fresh = url.searchParams.has("fresh");

  if (url.pathname === "/api/construction/audit") {
    const feeds = feedsFromEnv();
    if (!feeds || !Object.keys(feeds).length) {
      res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" }).end('{"error":"CONSTRUCTION_FEEDS not set"}');
      return;
    }
    // An audit with failed rows re-tries sooner: a transient feed 404 must not
    // pin "Unreachable" for six hours. (Ten minutes, not one: a re-pull costs
    // twenty feed fetches, unlike the single-fetch daily fallback below.)
    await serveJson(res, "audit", fresh, () => auditAll(feeds, { staleDays: STALE_DAYS }),
      (a) => (a && a.rows && a.rows.every((r) => r.ok) ? TTL_MS : 600000));
    return;
  }
  if (url.pathname === "/api/daily/day" || url.pathname === "/api/daily/report") {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") || "") ? url.searchParams.get("date") : null;
    const month = /^\d{4}-\d{2}$/.test(url.searchParams.get("month") || "") ? url.searchParams.get("month") : null;
    // Only a live answer earns the long TTL. A snapshot fallback cached for
    // six hours — in memory and, via max-age, at the CDN — held the date
    // pickers disabled long after a single feed timeout had passed.
    await serveJson(res, `daily:${date || month || "today"}`, fresh, () => getDaily({ date, month, fresh }),
      (d) => (d && d.live ? TTL_MS : 60000));
    return;
  }

  if (url.pathname === "/api/daily/photos") {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") || "") ? url.searchParams.get("date") : null;
    if (!date) { res.writeHead(400, { "content-type": "application/json" }).end('{"error":"date required"}'); return; }
    await serveJson(res, `photos:${date}`, fresh, () => getPhotos({ date, fresh }), (d) => photoTtl(date, d));
    return;
  }

  if (url.pathname === "/api/daily/areas") {
    await serveJson(res, "areas", fresh, getAreaPhotos,
      (a) => (a && a.ok && !a.errors ? TTL_MS : 60000));
    return;
  }

  if (url.pathname === "/api/weather") {
    await serveJson(res, "weather", fresh, getWeather);
    return;
  }

  // Batch export: HTML → PDF via headless Chromium (same engine as the print
  // dialog, so the PDFs match "Print for Owner" exactly). Needs npm install
  // or CHROME_PATH; without either it answers a clear error and everything
  // else keeps running dep-free.
  if (url.pathname === "/api/klien/render") {
    if (req.method !== "POST") { res.writeHead(405, { "content-type": "application/json" }).end('{"ok":false,"error":"POST {html} only"}'); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let html = null;
    try { html = JSON.parse(Buffer.concat(chunks).toString("utf8")).html; } catch {}
    if (typeof html !== "string" || !html || html.length > 2e6) {
      res.writeHead(400, { "content-type": "application/json" }).end('{"ok":false,"error":"html required (JSON {html}, ≤ 2 MB)"}');
      return;
    }
    const { renderPdf } = await import("./render-core.mjs");
    const out = await renderPdf(html);
    if (!out.ok) { res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(out)); return; }
    res.writeHead(200, { "content-type": "application/pdf", "cache-control": "no-store" }).end(Buffer.from(out.pdf));
    return;
  }

  // Client Report "Send": rapikan (Claude tidies + translates) and kirim
  // (PDF → Drive). Both need the team code header; see kirim-core.mjs.
  if (url.pathname === "/api/klien/rapikan" || url.pathname === "/api/klien/kirim") {
    const send = (status, data) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(data));
    if (req.method !== "POST") { send(405, { ok: false, error: "POST only" }); return; }
    const { checkKode, rapikan, kirim } = await import("./kirim-core.mjs");
    const k = checkKode(req.headers["x-klien-kode"]);
    if (!k.ok) { send(k.status, k); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    if (!body || typeof body !== "object") { send(400, { ok: false, error: "JSON body required" }); return; }
    const out = url.pathname.endsWith("rapikan")
      ? await rapikan(body)
      : await kirim(body, (await import("./render-core.mjs")).renderPdf);
    send(out.status, out.data);
    return;
  }

  // Client Report "Isi dari checklist" (Hub checklist → H/L/N lines).
  if (url.pathname === "/api/klien/checklist") {
    const { dariChecklist } = await import("./checklist-core.mjs");
    const units = (url.searchParams.get("unit") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const out = await dariChecklist({ units, date: url.searchParams.get("date") || "", days: url.searchParams.get("days") });
    res.writeHead(out.status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(out.data));
    return;
  }

  // Batch sheet config (which rows cover the picked date). Never cached.
  if (url.pathname === "/api/klien/batch") {
    let body = null;
    if (req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    }
    const qd = url.searchParams.get("date") || "";
    const out = await handleBatch({
      method: req.method,
      action: url.searchParams.get("action") || "",
      date: /^\d{4}-\d{2}-\d{2}$/.test(qd) ? qd : "",
      body,
    });
    res.writeHead(out.status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(out.data));
    return;
  }

  // Static files out of public/. Legacy path kept so old links still resolve.
  let rel = url.pathname === "/" || url.pathname === "/construction-audit.html" ? "index.html" : url.pathname.slice(1);
  const file = normalize(join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  try {
    const body = await readFile(file);
    const ext = file.slice(file.lastIndexOf("."));
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
server.listen(PORT, () => console.log(`Casa Nira report → http://localhost:${PORT}/  (cache ${TTL_MS / 60000}m)`));
