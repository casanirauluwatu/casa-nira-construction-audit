// Client Report "Isi dari checklist": turns the Hub field checklist
// (casa-nira-hub.vercel.app/checklist) into Indonesian Highlights /
// Lowlights / Next Steps lines per unit, for the week ending on a date.
// Send then hands them to Claude, which tidies, merges and translates.
//
// The Hub API has no CORS header, so the page asks this server instead.
// Read only; the checklist is already open to the team without sign-in.

const HUB = process.env.HUB_CHECKLIST_URL || "https://casa-nira-hub.vercel.app/api/data?koleksi=checklist";
let CACHE = null; // { at, rows }

async function rows() {
  if (CACHE && Date.now() - CACHE.at < 60e3) return CACHE.rows;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(HUB, { signal: ctl.signal });
    if (!r.ok) throw new Error(`Hub checklist HTTP ${r.status}`);
    const j = await r.json();
    const all = (j && j.koleksi && j.koleksi.checklist) || {};
    const out = Object.entries(all).map(([id, x]) => ({ id, ...x })).filter((x) => x && x.unit && !x.dihapus);
    CACHE = { at: Date.now(), rows: out };
    return out;
  } finally { clearTimeout(t); }
}

const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const PRIO = { Tinggi: 0, Sedang: 1, Rendah: 2 };

// "Mbah Karno: Repair kusen pintu" → "Repair kusen pintu" when the prefix is
// who does it (an area prefix like "Kolam:" stays). Owner reports name the
// work, not the people.
function judul(x) {
  let s = String(x.judul || "").replace(/\s+/g, " ").trim().replace(/[.。]+$/, "");
  const m = s.match(/^([^:]{2,30}):\s*(.+)$/);
  if (m) {
    const who = String(x.pelaksana || "").split(/\s*,\s*/).concat(String(x.pic || "").split(/\s*,\s*/)).filter(Boolean);
    if (who.some((w) => w.toLowerCase() === m[1].trim().toLowerCase()) || /^(pak|bu|mbah|mas|tim)\b/i.test(m[1])) s = m[2];
  }
  return s;
}
// Last human note (not the automatic "Status: … → …" log lines).
function alasan(x) {
  const n = (x.catatan || []).filter((c) => c && !c.sistem && c.teks && !/^(Status|Pelaksana|PIC internal|Deadline|Judul|Foto|Placeholder)\b/i.test(c.teks));
  const t = n.length ? String(n[n.length - 1].teks).replace(/\s+/g, " ").trim() : "";
  return t.length > 90 ? t.slice(0, 87) + "…" : t;
}

const MAX = { h: 8, l: 6, f: 8 };

export async function dariChecklist({ units, date, days }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return { status: 400, data: { ok: false, error: "date=YYYY-MM-DD required" } };
  const span = Math.max(1, Math.min(31, Number(days) || 7));
  const from = addDays(date, 1 - span), ahead = addDays(date, 14);
  let all;
  try { all = await rows(); } catch (e) { return { status: 502, data: { ok: false, error: String(e.message || e) } }; }
  const want = units && units.length ? new Set(units) : null;
  const by = {};
  for (const x of all) {
    if (want && !want.has(x.unit)) continue;
    (by[x.unit] ||= []).push(x);
  }
  const out = {};
  for (const [u, xs] of Object.entries(by)) {
    const done = xs.filter((x) => (x.status === "Selesai" && x.selesai >= from && x.selesai <= date) || x.status === "Cek SPV")
      .sort((a, b) => String(a.selesai || "9").localeCompare(String(b.selesai || "9")));
    const open = xs.filter((x) => x.status !== "Selesai");
    const held = open.filter((x) => x.status === "Tertahan");
    const late = open.filter((x) => x.status !== "Tertahan" && x.deadline && x.deadline < from)
      .sort((a, b) => (PRIO[a.prioritas] ?? 1) - (PRIO[b.prioritas] ?? 1) || a.deadline.localeCompare(b.deadline));
    const lateNow = open.filter((x) => x.status !== "Tertahan" && x.deadline && x.deadline >= from && x.deadline <= date && x.status !== "Dikerjakan");
    const doing = open.filter((x) => x.status === "Dikerjakan");
    const soon = open.filter((x) => x.status === "Belum mulai" && x.deadline && x.deadline > date && x.deadline <= ahead)
      .sort((a, b) => a.deadline.localeCompare(b.deadline));
    const uniq = (arr) => [...new Set(arr.filter(Boolean))];
    out[u] = {
      h: uniq(done.map((x) => judul(x) + (x.status === "Cek SPV" ? " (menunggu cek SPV)" : ""))).slice(0, MAX.h),
      l: uniq([
        ...held.map((x) => { const a = alasan(x); return judul(x) + " tertahan" + (a ? ": " + a : ""); }),
        ...lateNow.concat(late).map((x) => judul(x) + " belum selesai, lewat target"),
      ]).slice(0, MAX.l),
      f: uniq([...doing.map(judul), ...soon.map(judul)]).slice(0, MAX.f),
      n: { selesai: done.length, tertahan: held.length, terlambat: late.length + lateNow.length, dikerjakan: doing.length },
    };
  }
  return { status: 200, data: { ok: true, date, from, units: out } };
}
