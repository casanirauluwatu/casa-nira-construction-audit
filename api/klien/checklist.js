import { dariChecklist } from "../../checklist-core.mjs";

// Client Report "Isi dari checklist": GET ?date=YYYY-MM-DD&days=7&unit=A1,B3
// → Indonesian Highlights / Lowlights / Next Steps lines per unit from the
// Hub field checklist. See checklist-core.mjs.
export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  const q = req.query || {};
  const units = String(q.unit || "").split(",").map((s) => s.trim()).filter(Boolean);
  const out = await dariChecklist({ units, date: String(q.date || ""), days: q.days });
  res.status(out.status).json(out.data);
}
