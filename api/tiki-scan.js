// /api/tiki-scan.js — cari resi yang DICETAK pada tanggal/jam tertentu.
//
// GET /api/tiki-scan?date=2026-11-20&time=12:00-15:00&kota=&limit=20&start=&fresh=1
//
// Cara kerja: nomor resi TIKI 12 digit berurutan menurut waktu cetak
// (`sys_created_on`). Server mencari nomor pertama yang jam cetaknya >= awal
// jendela (binary search pada timeline), lalu membaca nomor berurutan sampai
// jam keluar dari jendela. Tidak perlu prefix, rentang, crawler, atau cache.
//
// Balasan: { ok, rows, scanned, startNumber, nextStart, exhausted, window, note }
// `nextStart` dipakai tombol "Lanjut" untuk meneruskan pemindaian.

import { scanTikiWindow } from "./_tiki.js";
import { parseTimeRange } from "../public/helpers.js";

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

  const date = String(req.query?.date || "").trim();
  const time = String(req.query?.time || "").trim();
  const kota = String(req.query?.kota || "").trim();
  const limit = req.query?.limit;
  const start = req.query?.start;
  const fresh = ["1", "true", "yes"].includes(String(req.query?.fresh || "").toLowerCase());

  if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(date)) {
    return res.status(400).json({ ok: false, error: "date harus YYYY-MM-DD atau YYYY-MM." });
  }

  let timeRange = null;
  if (time) {
    timeRange = parseTimeRange(time);
    if (!timeRange) {
      return res.status(400).json({ ok: false, error: "time harus HH:mm atau HH:mm-HH:mm." });
    }
  }

  try {
    const payload = await scanTikiWindow({
      date,
      timeRange,
      kota,
      limit,
      startNumber: start ? Number(start) : null,
      onlyFresh: fresh,
    });
    return res.status(200).json({ ok: true, date, time, kota, limit: Number(limit) || 20, ...payload });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message });
  }
}
