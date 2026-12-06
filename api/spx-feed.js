// /api/spx-feed.js — baca cache crawler (Upstash Redis) gaya AWB-siCepat.
//
// GET /api/spx-feed?date=2026-12-05&time=12:00-15:00&kota=bandung&limit=300
//   date: YYYY-MM-DD atau YYYY-MM
//   → { ok, date, count, meta, rows: [{ awb, cetak, terakhir, status, tujuan,
//       tujuanAlamat, jam, matchTanggal, jenis }] }
//
// Aturan cocok: HANYA waktu CETAK resi (SLSTN Created / Created / Manifested),
// toleransi ±5 menit seperti scan langsung. Checkpoint gerakan TIDAK pernah
// dijadikan hasil — user menolak resi cetak 24 Nov muncul untuk pencarian
// 5 Des hanya karena paketnya bergerak hari itu. `gerakanCocok` dihitung
// supaya UI bisa menjelaskan bahwa gerakan memang ada tapi bukan waktu cetak.

import { matchDestination } from "../public/helpers.js";

const UPSTASH_URL = process.env.UPSTASH_URL || "https://normal-louse-172843.upstash.io";
const UPSTASH_TOKEN = process.env.UPSTASH_TOKEN || "gQAAAAAAAqMrAAIgcDE1OWU5Mjc3YmJlZmI0MGZkOTY2YWMxZDUzNGYzZDYyNw";
const TIME_TOLERANCE_MIN = 5;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

async function redis(...args) {
  const response = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args.map((value) => String(value))),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`upstash HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(String(payload.error));
  return payload.result;
}

function parseTimeRange(value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})(?:\s*-\s*(\d{1,2}):(\d{2}))?$/);
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = match[3] ? Number(match[3]) * 60 + Number(match[4]) : start;
  if (start > end) return null;
  return { start, end };
}

function dayKeys(date) {
  if (date.length === 10) return [`spx:day:${date}`];
  const [year, month] = date.split("-").map(Number);
  const total = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const keys = [];
  for (let day = 1; day <= total; day++) keys.push(`spx:day:${date}-${String(day).padStart(2, "0")}`);
  return keys;
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
    return res.status(204).end();
  }
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Method not allowed" });

  const date = String(req.query?.date || "").trim();
  const kota = String(req.query?.kota || "").trim();
  const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 300));
  const timeRange = parseTimeRange(req.query?.time);

  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(date)) {
    return res.status(400).json({ ok: false, error: "date harus YYYY-MM-DD atau YYYY-MM." });
  }
  if (req.query?.time && !timeRange) {
    return res.status(400).json({ ok: false, error: "time harus HH:mm atau HH:mm-HH:mm." });
  }

  try {
    const keys = dayKeys(date);
    const bodies = (await redis("MGET", ...keys)) || [];
    const rows = [];
    let movementCount = 0;

    for (let index = 0; index < keys.length; index++) {
      const body = bodies[index];
      if (!body) continue;
      const day = keys[index].slice("spx:day:".length);
      let list = null;
      try {
        list = JSON.parse(body);
      } catch {
        continue;
      }
      if (!Array.isArray(list)) continue;
      for (const row of list) {
        const [awb, cetak, terakhir, status, tujuan, alamat, times] = row;
        const cetakText = cetak ? String(cetak) : "";
        const cetakDay = cetakText.slice(0, 10);
        const cetakTime = cetakText.slice(11, 16);
        const sameDay = cetakDay === day;

        // Gerakan hanya dihitung untuk penjelasan, tidak pernah jadi hasil.
        const movementHit = (times || []).some((time) => {
          if (!timeRange) return true;
          const [hour, minute] = String(time).split(":").map(Number);
          const minutes = hour * 60 + minute;
          return minutes + TIME_TOLERANCE_MIN >= timeRange.start && minutes - TIME_TOLERANCE_MIN <= timeRange.end;
        });
        if (!sameDay || !cetakTime) {
          if (movementHit) movementCount++;
          continue;
        }
        if (timeRange) {
          const [hour, minute] = cetakTime.split(":").map(Number);
          const minutes = hour * 60 + minute;
          if (minutes + TIME_TOLERANCE_MIN < timeRange.start || minutes - TIME_TOLERANCE_MIN > timeRange.end) {
            if (movementHit) movementCount++;
            continue;
          }
        }
        const areaText = [tujuan, alamat].filter(Boolean).join(" ");
        if (kota && !matchDestination(areaText, kota)) continue;
        rows.push({
          awb,
          cetak: cetakText,
          terakhir: terakhir || "",
          status: status || "",
          tujuan: tujuan || "",
          tujuanAlamat: alamat || "",
          matchTanggal: day,
          jam: [cetakTime],
          jenis: "cetak",
        });
      }
    }

    rows.sort((a, b) => (a.jam[0] || "").localeCompare(b.jam[0] || "") || a.awb.localeCompare(b.awb));

    let meta = null;
    try {
      const rawMeta = await redis("GET", "spx:meta");
      meta = rawMeta ? JSON.parse(rawMeta) : null;
    } catch {
      meta = null;
    }

    return res.status(200).json({
      ok: true,
      date,
      time: req.query?.time || "",
      tolerance: TIME_TOLERANCE_MIN,
      count: rows.length,
      gerakanCocok: movementCount,
      truncated: rows.length > limit,
      rows: rows.slice(0, limit),
      meta,
    });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message || "cache tidak bisa dibaca" });
  }
}
