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
          // Marker box on the photo, 0..1000 of the image's width/height.
          // tag "" = no box (nothing specific to point at).
          tag: { type: "string" },
          x0: { type: "integer" },
          y0: { type: "integer" },
          x1: { type: "integer" },
          y1: { type: "integer" },
        },
        required: ["id", "label", "caption", "tag", "x0", "y0", "x1", "y1"],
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
- Highlights, Lowlights and Next Steps are what the owner reads first. Make every line clear, direct and concrete: what, where, and its state, in 4 to 10 words. No filler ("various", "ongoing works", "continued progress"), no hedging, no internal jargon. One line each, no full stop at the end, start with the thing (e.g. "Kitchen pendant lamps installed", "Pool tiling complete, water test next").
  Highlights: work completed or clearly advanced, the milestones an owner cares about (structure, roof, MEP, finishes, pool, joinery, fittings installed). Group small items of the same trade or room into one line. At most 5.
  Lowlights: only substantial issues an owner should know: a delay to a visible milestone, a defect that needs real rework, something waiting on a decision or a material that holds up the next stage. Leave out routine snagging and touch ups, small position fixes, cleaning, internal coordination, who pays for what, tests still in progress with no problem found, and anything already fixed. Say the issue and what is being done about it in one line (e.g. "Pool booster pump on hold, replacement pipes ordered"). If nothing substantial, return an empty list: an empty Lowlights is fine. At most 3.
  Next steps: the main actionable tasks for the coming week, each a clear action (e.g. "Install balcony glass railing", "Pressure test pool pump line"). At most 5.
- Photos: keep every photo id you are given, in the same order. For each:
  label: 3 to 7 words in Title Case, "Area · Status", e.g. "Corridor · French Pattern Marble in Progress".
  caption: one sentence, starting with the area in lower case after a capital first letter and a colon, e.g. "Corridor: the remaining floor is being laid in French pattern marble." If the note is empty, write the best neutral label you can from the area name given and an empty caption.
- Marker box: each photo is attached right after its id and note. Put ONE box around the thing the note is about (the installed mirror, the marble floor being laid, the stone cladding, the concrete base, the lamps). Give its corners as x0,y0 (top left) and x1,y1 (bottom right) on a 0 to 1000 scale of the image width and height, tight around that thing but whole. tag: 1 to 3 words in sentence case naming it, e.g. "Mirrors installed", "Terrazzo floor", "Next: polished concrete". If nothing specific in the photo matches the note, or the note is empty, use tag "" and all four numbers 0.
- The Highlights, Lowlights and Next Steps notes are often raw task titles from the site checklist (sometimes with suffixes like "belum selesai, lewat target" or "menunggu cek SPV"). Merge near duplicates and closely related items into one line (for example several socket and lamp position fixes become one line) and keep only what matters to an owner, within the limits above. An item marked overdue is a lowlight only if it is substantial by the rule above; otherwise it belongs in Next Steps as an action, or nowhere. Never name people, foremen, vendors or suppliers: describe the work, not who does it ("utility provider" is fine for PLN).
- photo_notes lists the site team's description of every photo this period, newest first. When a section's own notes are empty, build it from photo_notes instead: Highlights from work the photos show done or advancing, Next Steps from work they show under way that still needs finishing. Only add a Lowlight from photo_notes when a note states a problem. When the sections do have notes, use photo_notes only to confirm or merge, never to pad.
- When a call carries no Highlights, Lowlights or Next Steps notes and no photo_notes, return empty lists for those sections.
`;

// The photo as Claude should see it: the same Drive thumbnail the page shows,
// fetched here (public files, no auth), so the box lands on the same picture.
async function thumb(id) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1000`, { redirect: "follow", signal: ctl.signal });
    const type = (r.headers.get("content-type") || "").split(";")[0];
    if (!r.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 4.5e6) return null;
    return { type: "image", source: { type: "base64", media_type: type, data: buf.toString("base64") } };
  } catch { return null; } finally { clearTimeout(t); }
}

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
      photos: photos.map((p, i) => ({ id: p.id, label: p.note ? "Area " + (i + 1) + " · " + p.note.split(" ").slice(0, 4).join(" ") : "Site Progress", caption: en(p.note),
        box: p.note ? { x0: 200 + 40 * i, y0: 300, x1: 700, y1: 650, tag: "Mock box " + (i + 1) } : null })),
    } } };
  }

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { status: 500, data: { ok: false, error: "ANTHROPIC_API_KEY is not set on the server." } };

  // Photos travel with their notes, one image block after each id line.
  // Many photos in one answer overran max_tokens (38 photos cut the JSON
  // short), so they go in groups of PER_CALL, all at once: the first call
  // also carries Highlights / Lowlights / Next Steps, the rest only photos.
  const imgs = await Promise.all(photos.map((p) => thumb(p.id)));
  const PER_CALL = 10;
  const groups = [];
  for (let i = 0; i < Math.max(photos.length, 1); i += PER_CALL) groups.push(i);
  const call = async (start, i) => {
    const ph = photos.slice(start, start + PER_CALL);
    const inp = i === 0
      ? { ...input, photo_notes: photos.map((p) => p.note).filter(Boolean), photos: ph }
      : { ...input, highlights: [], lowlights: [], next_steps: [], photos: ph };
    const content = [{ type: "text", text: "Notes for this week's report, as JSON (photo images follow, each after its id):\n" + JSON.stringify(inp, null, 1) }];
    ph.forEach((p, k) => {
      const img = imgs[start + k];
      content.push({ type: "text", text: `Photo id ${p.id}${img ? "" : " (image unavailable: give tag \"\" and zeros)"} · note: ${p.note || "(none)"}` });
      if (img) content.push(img);
    });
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
        max_tokens: 8000,
        system: SYSTEM,
        messages: [{ role: "user", content }],
        output_config: { format: { type: "json_schema", schema: SCHEMA } },
      }),
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error("Claude API: " + ((j && j.error && j.error.message) || "HTTP " + res.status));
    if (j && j.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off (too long). Drop a few photos with ✕ and send again.");
    const text = ((j && j.content) || []).filter((c) => c.type === "text").map((c) => c.text).join("");
    try { return { result: JSON.parse(text), usage: j.usage || null }; }
    catch { throw new Error("Claude answered something that is not JSON."); }
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 55000);
  try {
    let parts;
    try { parts = await Promise.all(groups.map(call)); }
    catch (e) {
      if (e && e.name === "AbortError") throw e;
      return { status: 502, data: { ok: false, error: String((e && e.message) || e) } };
    }
    const result = { ...parts[0].result, photos: parts.flatMap((x) => x.result.photos || []) };
    const usage = parts.reduce((u, x) => ({ input_tokens: u.input_tokens + ((x.usage && x.usage.input_tokens) || 0), output_tokens: u.output_tokens + ((x.usage && x.usage.output_tokens) || 0) }), { input_tokens: 0, output_tokens: 0 });
    // Keep the photo order and ids the page sent, whatever came back.
    const byId = new Map((result.photos || []).map((p) => [p.id, p]));
    result.photos = photos.map((p) => byId.get(p.id) || { id: p.id, label: "Site Progress", caption: "", tag: "" });
    // A box only survives if it is a real rectangle on the picture.
    const c = (v) => Math.max(0, Math.min(1000, Math.round(Number(v) || 0)));
    for (const p of result.photos) {
      const x0 = c(Math.min(p.x0, p.x1)), x1 = c(Math.max(p.x0, p.x1)), y0 = c(Math.min(p.y0, p.y1)), y1 = c(Math.max(p.y0, p.y1));
      p.box = p.tag && x1 - x0 >= 20 && y1 - y0 >= 20 ? { x0, y0, x1, y1, tag: p.tag } : null;
      delete p.x0; delete p.y0; delete p.x1; delete p.y1; delete p.tag;
    }
    const strip = (s) => String(s || "").replace(/\s[-–—]\s/g, " · ").replace(/[–—]/g, " ");
    for (const k of ["highlights", "lowlights", "next_steps"]) result[k] = (result[k] || []).map(strip);
    for (const p of result.photos) { p.label = strip(p.label); p.caption = strip(p.caption); if (p.box) p.box.tag = strip(p.box.tag); }
    return { status: 200, data: { ok: true, model: MODEL(), usage, calls: parts.length, result } };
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
