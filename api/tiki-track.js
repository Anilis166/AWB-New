// /api/tiki-track.js — detail satu resi TIKI
//
// GET /api/tiki-track?awb=660112860598
//   → { ok: true, result: { awb, status, createdDate, createdTime, destination,
//       destinationAddress, history: [...] } }
// Nomor tidak ada → HTTP 404 { ok: false, error }.

import { buildTikiResult, normalizeTikiResi } from "../public/tiki-data.js";
import { tikiConnote } from "./_tiki.js";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

export default async function handler(req, res) {
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Gunakan GET." });

  const awb = normalizeTikiResi(req.query?.awb);
  if (!/^\d{10,13}$/.test(awb)) {
    return res.status(400).json({ ok: false, error: "Nomor resi TIKI harus 12 digit angka." });
  }

  try {
    const item = await tikiConnote(awb);
    if (!item) {
      return res.status(404).json({ ok: false, error: `Nomor resi ${awb} tidak terdaftar di TIKI.` });
    }
    return res.status(200).json({ ok: true, result: buildTikiResult(item) });
  } catch (error) {
    return res.status(502).json({ ok: false, error: `Gagal menghubungi TIKI: ${error.message}` });
  }
}
