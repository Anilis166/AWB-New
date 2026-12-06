// /api/spx-scan.js — Vercel Serverless Function
// Scan SPX berdasarkan rentang nomor (prefix 6 digit + serial 5 digit).
// API SPX tidak punya endpoint daftar AWB, jadi nomor dipindai satu per satu
// lalu checkpoint-nya dicocokkan dengan tanggal/jam target — sama seperti
// AWB Tool (SPX) By RB.
//
// GET /api/spx-scan?prefix=065212&from=64000&to=66000&date=2026-11-20&time=12:00-15:00
//   → { ok, scanned, found, matches: [{ awb, status, matched_date, matched_time, ... }] }
// Fungsi serverless dibatasi waktu eksekusi, jadi klien memanggil endpoint ini
// per bongkahan (chunk) lalu mengumpulkan hasilnya sendiri.

import { createHash } from "node:crypto";
import { formatSpxDateTime, findSpxPrintCheckpoint, matchSpxCheckpoint, matchSpxCreation } from "../public/spx-data.js";

const SPX_BASE = "https://spx.co.id";
const SPX_SALT = "MGViZmZmZTYzZDJhNDgxY2Y1N2ZlN2Q1ZWJkYzlmZDY=";

// Batas per panggilan supaya tetap di bawah maxDuration serverless.
const MAX_RANGE = 800;
// SPX membalas retcode 100310002 ("Too many requests") kalau dipukul terlalu
// cepat. Concurrency dijaga rendah + permintaan diberi jeda kecil, dan yang
// kena throttle dicoba ulang dengan backoff — tanpa ini nomor valid terlewat
// dan hasil scan jadi tidak konsisten antar-run.
// Concurrency 8 = titik aman: 800 nomor turun dari ~19 detik (4) ke ~10
// detik, throttle hampir nol. Di 12 throttle meledak (564x dalam 800 nomor)
// dan nomor valid jadi terlewat.
const CONCURRENCY = Number(process.env.SPX_SCAN_CONCURRENCY || 8);
const PACE_MS = Number(process.env.SPX_SCAN_PACE_MS || 60);
const THROTTLE_RETRIES = 4;
const REQUEST_TIMEOUT_MS = 15000;
const TIME_TOLERANCE_MIN = 5;
const SOFT_DEADLINE_MS = Number(process.env.SPX_SCAN_DEADLINE_MS || 45000);
const THROTTLE_CODE = 100310002;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function locationName(location) {
  if (!location) return "";
  if (typeof location === "string") return location;
  return location.location_name || location.full_address || location.name || "";
}

// Satu nomor SPX → entri tracking, atau null kalau tidak ada data.
// Melempar { throttled: true } kalau SPX menolak karena laju permintaan.
async function fetchSpxTracking(awb, signal) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHash("sha256").update(`${awb}${timestamp}${SPX_SALT}`).digest("hex");
  const trackingNumber = `${awb}|${timestamp}${signature}`;
  const url = `${SPX_BASE}/api/v2/fleet_order/tracking/search?sls_tracking_number=${encodeURIComponent(trackingNumber)}`;

  const response = await fetch(url, {
    headers: {
      accept: "application/json, text/plain, */*",
      "accept-language": "id-ID,id;q=0.9",
      referer: `${SPX_BASE}/m/tracking-detail/${encodeURIComponent(awb)}`,
      source: "mobile",
      "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "x-language": "id",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    return null;
  }

  // Kena rate limit → coba ulang dengan backoff, jangan dianggap "tidak ada".
  if (payload?.retcode === THROTTLE_CODE) {
    throw Object.assign(new Error("throttled"), { throttled: true });
  }

  const data = payload?.data;
  const records = Array.isArray(data?.tracking_list)
    ? data.tracking_list
    : Array.isArray(data?.sls_tracking_info?.records)
      ? data.sls_tracking_info.records
      : Array.isArray(data?.records)
        ? data.records
        : [];
  if (!response.ok || payload?.retcode !== 0 || records.length === 0) return null;

  const newest = records[0] || {};
  const latestDate = newest.timestamp ? formatSpxDateTime(Number(newest.timestamp)) : null;

  return {
    awb,
    status: newest.status || data?.current_status || "",
    note: newest.message || "",
    location: locationName(newest.current_location) || locationName(newest.next_location),
    latest_date: latestDate,
    records: records.map((record) => {
      const iso = record.timestamp
        ? new Date(Number(record.timestamp) * 1000).toISOString()
        : typeof record.actual_time === "number"
          ? new Date(record.actual_time * 1000).toISOString()
          : String(record.actual_time || "");
      return {
        actual_time: iso,
        status: String(record.status || record.tracking_name || ""),
        description: String(record.message || record.description || ""),
        location: locationName(record.current_location) || locationName(record.next_location),
      };
    }),
  };
}

function parseTimeRange(value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})(?:\s*-\s*(\d{1,2}):(\d{2}))?$/);
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = match[3] ? Number(match[3]) * 60 + Number(match[4]) : start;
  if (start > end) return null;
  return { start, end };
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
    return res.status(204).end();
  }
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Method not allowed" });

  const prefix = String(req.query?.prefix || "").trim();
  const from = Number(req.query?.from);
  const to = Number(req.query?.to);
  const targetDate = String(req.query?.date || "").trim();
  const timeRange = parseTimeRange(req.query?.time);
  const matchOnly = String(req.query?.matchOnly ?? "1") !== "0";

  if (!/^\d{6}$/.test(prefix)) {
    return res.status(400).json({
      ok: false,
      error: "Prefix harus 6 digit angka.",
    });
  }
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 99999 || from > to) {
    return res.status(400).json({ ok: false, error: "Rentang serial tidak valid." });
  }
  if (to - from + 1 > MAX_RANGE) {
    return res.status(400).json({
      ok: false,
      error: `Maksimal ${MAX_RANGE} nomor per panggilan. Pecah rentangnya.`,
    });
  }
  if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(targetDate)) {
    return res.status(400).json({ ok: false, error: "Tanggal harus YYYY-MM-DD atau YYYY-MM." });
  }
  if (req.query?.time && !timeRange) {
    return res.status(400).json({ ok: false, error: "Jam harus HH:mm atau HH:mm-HH:mm." });
  }

  const controller = new AbortController();
  const deadline = Date.now() + SOFT_DEADLINE_MS;
  const isOutOfTime = () => controller.signal.aborted || Date.now() > deadline;

  const serials = [];
  for (let serial = from; serial <= to; serial++) serials.push(serial);

  let cursor = 0;
  let scanned = 0;
  let found = 0;
  let failed = 0;
  let throttledCount = 0;
  const completed = new Set();
  const retryQueue = [];
  const matches = [];

  const handleEntry = (entry, serial) => {
    found++;
    // Prefilter hanya loloskan resi yang jam CETAKNYA cocok dengan kolom
    // TANGGAL/JAM. Checkpoint gerakan tidak dihitung, sesuai permintaan:
    // hasil harus sesuai awal cetak resi.
    let hit = matchSpxCreation(entry.records, targetDate, timeRange, TIME_TOLERANCE_MIN);
    if (!hit && !findSpxPrintCheckpoint(entry.records)) {
      // Endpoint tracking/search sering hanya mengirim beberapa checkpoint
      // terakhir, jadi jejak cetak bisa tidak ada. Jangan langsung buang:
      // kirim sebagai kandidat dan biarkan klien memverifikasi dengan riwayat
      // lengkap /api/spx-track. Dua kasus:
      // 1. ada checkpoint gerakan di window target → kandidat;
      // 2. tanggal target lebih lama dari checkpoint tertua → jam cetak
      //    mungkin di luar window riwayat, jadi kandidat juga.
      hit = matchSpxCheckpoint(entry.records, targetDate, timeRange, TIME_TOLERANCE_MIN);
      if (!hit && entry.records.length > 0) {
        const oldest = formatSpxDateTime(
          entry.records[entry.records.length - 1].actual_time
            ?? entry.records[entry.records.length - 1].timestamp,
        );
        if (oldest && targetDate < oldest.date) {
          hit = { record: entry.records[entry.records.length - 1], dateTime: oldest };
        }
      }
    }
    if (hit) {
      matches.push({
        awb: entry.awb,
        serial,
        status: entry.status,
        note: entry.note,
        location: entry.location,
        matched_date: hit.dateTime.date,
        matched_time: hit.dateTime.time,
        matched_status: hit.record.status,
        matched_note: hit.record.description,
        matched_location: hit.record.location,
        latest_date: entry.latest_date,
        records: entry.records,
      });
    } else if (!matchOnly) {
      matches.push({
        awb: entry.awb,
        serial,
        status: entry.status,
        note: entry.note,
        location: entry.location,
        matched_date: null,
        matched_time: null,
        latest_date: entry.latest_date,
        records: entry.records,
      });
    }
  };

  const workers = Array.from({ length: Math.min(CONCURRENCY, serials.length) }, async () => {
    while (cursor < serials.length) {
      if (isOutOfTime()) return;
      const serial = serials[cursor++];
      const awb = `SPXID${prefix}${String(serial).padStart(5, "0")}B`;
      let entry = null;

      for (let attempt = 0; attempt <= THROTTLE_RETRIES; attempt++) {
        if (isOutOfTime()) return;
        try {
          entry = await fetchSpxTracking(awb, controller.signal);
          break;
        } catch (error) {
          if (!error?.throttled) {
            failed++;
            completed.add(serial);
            entry = undefined;
            break;
          }
          throttledCount++;
          if (attempt === THROTTLE_RETRIES) {
            // Masih ditolak → simpan untuk pass kedua, jangan tinggalkan lubang.
            retryQueue.push(serial);
            entry = undefined;
            break;
          }
          await sleep(PACE_MS * 4 * (attempt + 1) + Math.random() * 200);
        }
      }
      if (entry === undefined) continue; // sudah ditangani di atas
      if (isOutOfTime()) return;

      scanned++;
      if (entry) handleEntry(entry, serial);
      completed.add(serial);
      if (PACE_MS > 0) await sleep(PACE_MS);
    }
  });

  await Promise.all(workers);

  // Pass kedua: nomor yang masih kena throttle dicoba lagi dengan laju
  // perlahan, supaya hasil lengkap tanpa menyuruh klien mengulang rentang
  // yang sudah dipindai (dulu itu menyebabkan pemindaian berulang 3x).
  if (retryQueue.length > 0 && !isOutOfTime()) {
    let retryIndex = 0;
    const retryWorkers = Array.from({ length: Math.min(2, retryQueue.length) }, async () => {
      while (retryIndex < retryQueue.length) {
        if (isOutOfTime()) return;
        const serial = retryQueue[retryIndex++];
        if (completed.has(serial)) continue;
        const awb = `SPXID${prefix}${String(serial).padStart(5, "0")}B`;
        try {
          const entry = await fetchSpxTracking(awb, controller.signal);
          scanned++;
          if (entry) handleEntry(entry, serial);
          completed.add(serial);
        } catch {
          // Tetap gagal → biar klien yang mengulang nomor ini.
        }
        await sleep(PACE_MS * 6);
      }
    });
    await Promise.all(retryWorkers);
  }

  if (isOutOfTime()) controller.abort();

  matches.sort((a, b) => a.serial - b.serial);
  // Nomor yang belum benar-benar selesai (termasuk yang terlanjur
  // di-assign tapi batal karena deadline) harus dipindai ulang oleh klien.
  let nextFrom = to + 1;
  for (let serial = from; serial <= to; serial++) {
    if (!completed.has(serial)) {
      nextFrom = serial;
      break;
    }
  }
  const truncated = nextFrom <= to;
  return res.status(200).json({
    ok: true,
    prefix,
    from,
    to,
    // Kalau kena deadline, klien melanjutkan dari nextFrom.
    nextFrom,
    scanned,
    found,
    failed,
    throttled: throttledCount,
    matchOnly,
    matches,
    truncated,
  });
}
