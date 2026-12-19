// Client Report "Send": the two server steps behind it, shared by the Vercel
// functions (api/klien/rapikan.js, api/klien/kirim.js) and the Node server.
//
//   rapikan — the Indonesian notes typed on the tab (photo descriptions,
//             Highlights, Lowlights, Next Steps) go to Claude, which tidies
//             the wording and answers them in English, in the B3 report style:
//             a short label for each photo plus a one-sentence caption.
//   kirim   — the reviewed English report (its HTML) is printed to PDF by the
//             same headless Chromium as the batch export, then handed to the
//             batch-export Apps Script, which files it in Drive under
//             "Casa Nira — Client Reports/<unit>/" and answers the link.
//
// Both refuse unless the request carries the team code (KLIEN_KODE): the page
// is public and the repo is public, and rapikan spends API credit.
//
// Env:
//   ANTHROPIC_API_KEY  Claude API key (Console → API keys). Server side only.
//   KLIEN_KODE         shared code the team types once in the tab.
//   KLIEN_MODEL        optional, default claude-sonnet-5-5.
//   BATCH_FEED         the batch-export Apps Script /exec (already used by
//                      Batch Export ZIP); needs scriptVersion v5+ for "simpan".
//   KLIEN_MOCK=1       local testing only: no Claude call, no Drive upload.
//
// Node 18+, no dependencies beyond the PDF renderer the batch export uses.

import { timingSafeEqual } from "node:crypto";
import { callBatchFeed } from "./batch-core.mjs";

const MODEL = () => process.env.KLIEN_MODEL || "claude-sonnet-5-5";
const API_VERSION = "2026-10-21";
const UNIT_RE = /^[A-D]\d$/;

export function checkKode(given) {
  const want = process.env.KLIEN_KODE || "";
  if (!want) return { ok: false, status: 500, error: "KLIEN_KODE is not set on the server. Set it in the Vercel project's environment variables." };
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, status: 401, error: "Kode tim salah." };
  return { ok: true };
}

const clean = (s, max = 1200) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, max);
const lines = (s) => String(s || "").split(/\n|•|;/).map((x) => clean(x, 400)).filter(Boolean);

// What the model must answer. Every object closes with additionalProperties
// false, as structured outputs require.
const SCHEMA = {
  type: "object",
  properties: {
    highlights: { type: "array", items: { type: "string" } },
    lowlights: { type: "array", items: { type: "string" } },
    next_steps: { type: "array", items: { type: "string" } },
    photos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          caption: { type: "string" },
        },
        required: ["id", "label", "caption"],
        additionalProperties: false,
      },
    },
  },
  required: ["highlights", "lowlights", "next_steps", "photos"],
  additionalProperties: false,
};

const SYSTEM = `You write the weekly construction progress report that Casa Nira Uluwatu (a villa development in Bali) sends to each villa owner. The site team gives you rough notes in Indonesian; you return polished, plain English for an owner who is not a builder.

Rules:
- Translate and tidy only. Never add facts, quantities, dates, causes or promises that the notes do not state. If a note is vague, stay vague.
- Short, calm, factual sentences. British spelling. No jargon an owner would not know; explain site terms plainly (rabat = concrete base, acian = skim coat, plester = render, waterproofing stays waterproofing, kusen = frame, plafon = ceiling).
- Never use hyphens or dashes of any kind in the text (no "-", "–", "—"). Rephrase instead (write "follow up", "built in", "two storey"). Use a colon or a middle dot "·" where a separator is needed.
- Highlights: work completed or clearly advanced this week. Lowlights: delays, defects, waiting on material, repairs needed. Next steps: the main tasks planned next. One short line each, no full stop at the end, start with the thing (e.g. "Kitchen pendant lamps installed").
- Photos: keep every photo id you are given, in the same order. For each:
  label: 3 to 7 words in Title Case, "Area · Status", e.g. "Corridor · French Pattern Marble in Progress".
  caption: one sentence, starting with the area in lower case after a capital first letter and a colon, e.g. "Corridor: the remaining floor is being laid in French pattern marble." If the note is empty, write the best neutral label you can from the area name given and an empty caption.
- If a section has no notes, return an empty list for it.`;

export async function rapikan(body) {
  const unit = clean(body && body.unit, 8);
  if (!UNIT_RE.test(unit) && !/^[A-Za-z _]{2,30}$/.test(unit)) return { status: 400, data: { ok: false, error: "unit required" } };
  const photos = Array.isArray(body.photos) ? body.photos.slice(0, 40).map((p) => ({ id: clean(p.id, 80), note: clean(p.note, 600) })).filter((p) => p.id) : [];
  const input = {
    unit,
    villa_type: clean(body.type, 40),
    period: clean(body.period, 80),
    highlights: lines(body.highlights),
    lowlights: lines(body.lowlights),
    next_steps: lines(body.next),
    photos,
  };
  if (!photos.length && !input.highlights.length && !input.lowlights.length && !input.next_steps.length) {
    return { status: 400, data: { ok: false, error: "Nothing to tidy: add photo descriptions or highlights first." } };
  }

  if (process.env.KLIEN_MOCK === "1") {
    const en = (s) => (s ? "[EN] " + s : "");
    return { status: 200, data: { ok: true, mock: true, result: {
      highlights: input.highlights.map(en), lowlights: input.lowlights.map(en), next_steps: input.next_steps.map(en),
      photos: photos.map((p, i) => ({ id: p.id, label: p.note ? "Area " + (i + 1) + " · " + p.note.split(" ").slice(0, 4).join(" ") : "Site Progress", caption: en(p.note) })),
    } } };
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { status: 500, data: { ok: false, error: "ANTHROPIC_API_KEY is not set on the server." } };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 50000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctl.signal,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + key,
        "anthropic-version": API_VERSION,
      },
      body: JSON.stringify({
        model: MODEL(),
        max_tokens: 4000,
        system: SYSTEM,
        messages: [{ role: "user", content: "Notes for this week's report, as JSON:\n" + JSON.stringify(input, null, 1) }],
        output_config: { format: { type: "json_schema", schema: SCHEMA } },
      }),
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (j && j.error && j.error.message) || "HTTP " + res.status;
      return { status: 502, data: { ok: false, error: "Claude API: " + msg } };
    }
    const text = ((j && j.content) || []).filter((c) => c.type === "text").map((c) => c.text).join("");
    let result;
    try { result = JSON.parse(text); } catch { return { status: 502, data: { ok: false, error: "Claude answered something that is not JSON." } }; }
    // Keep the photo order and ids the page sent, whatever came back.
    const byId = new Map((result.photos || []).map((p) => [p.id, p]));
    result.photos = photos.map((p) => byId.get(p.id) || { id: p.id, label: "Site Progress", caption: "" });
    const strip = (s) => String(s || "").replace(/\s[-–—]\s/g, " · ").replace(/[–—]/g, " ");
    for (const k of ["highlights", "lowlights", "next_steps"]) result[k] = (result[k] || []).map(strip);
    for (const p of result.photos) { p.label = strip(p.label); p.caption = strip(p.caption); }
    return { status: 200, data: { ok: true, model: MODEL(), usage: j.usage || null, result } };
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    return { status: 504, data: { ok: false, error: timedOut ? "Claude took too long. Try Send again." : "Claude unreachable: " + (e.message || e) } };
  } finally {
    clearTimeout(timer);
  }
}

export async function kirim(body, renderPdf) {
  const unit = clean(body && body.unit, 8);
  const name = clean(body && body.name, 160).replace(/[\\/:*?"<>|]/g, " ");
  const html = body && typeof body.html === "string" ? body.html : "";
  if (!unit || !name || !html || html.length > 2e6) return { status: 400, data: { ok: false, error: "unit, name and html (≤ 2 MB) required" } };

  const out = await renderPdf(html);
  if (!out.ok) return { status: 500, data: out };
  const pdf = Buffer.from(out.pdf);

  if (process.env.KLIEN_MOCK === "1" && !process.env.BATCH_FEED) {
    return { status: 200, data: { ok: true, mock: true, name: name + ".pdf", bytes: pdf.length, url: null } };
  }
  const r = await callBatchFeed({ method: "POST", body: { action: "simpan", unit, name: name + ".pdf", pdf: pdf.toString("base64") } });
  if (r.status !== 200 || !r.data || !r.data.ok) {
    const d = r.data || {};
    let err = d.error || "Drive upload failed";
    if (/unknown action/.test(err)) err = "batch-export.gs behind BATCH_FEED is outdated: paste the current file in Apps Script and deploy a New version (needs v5).";
    return { status: r.status === 200 ? 502 : r.status, data: { ok: false, error: err } };
  }
  return { status: 200, data: { ok: true, name: r.data.name, bytes: pdf.length, url: r.data.url, folderUrl: r.data.folderUrl, replaced: r.data.replaced || 0 } };
}
