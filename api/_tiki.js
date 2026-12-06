// ═══════════════════════════════════════════════════════
// _tiki.js — modul server bersama untuk API TIKI (bukan endpoint)
//
// Sumber data: mobile API TIKI
//   POST https://my.tiki.id/api/android/v4/connote/information
//   body { cnno, member_code: "" }  + Authorization: JWT HS256
// Jawaban: { status: 200, response: [ { cnno, sys_created_on, ... , history } ] }
// Resi tidak ada → HTTP 200 + response: [] (BUKAN 404).
//
// Nomor resi TIKI 12 digit dan BERURUTAN menurut waktu cetak
// (660100000000 = 2025-12-04, 660113000000 = 2026-11-24, ±36.600 nomor/hari,
// kepadatan ~100%). Karena itu pencarian tanggal/jam tidak butuh crawler:
// cari nomor pertama yang jam cetaknya >= target (binary search), lalu baca
// nomor berurutan sampai jam keluar dari jendela.
// ═══════════════════════════════════════════════════════

import crypto from "node:crypto";
import { buildTikiResult, isFreshTiki, tikiAreaText, tikiEpoch } from "../public/tiki-data.js";
import { matchDestination } from "../public/helpers.js";

const TIKI_INFO_URL = "https://my.tiki.id/api/android/v4/connote/information";
const TIKI_SECRET =
  process.env.TIKI_JWT_SECRET ||
  "xMhdbrzkML2Scqu4K5CiUf7xwxQNH6PzttZqJeniTiONlh6xPvEToT1GMj6Dlyb19qhbMDZSX08NyBNXIEGLan1QGhcDtFTE0jk1";

const TIME_TOLERANCE_MIN = 2;
// Kuota TIKI: header x-ratelimit-limit = 2000 per window. Kalau habis, API
// tetap membalas HTTP 200 dengan response: [] — PERSIS seperti nomor yang belum
// terpakai. Karena itu sisa kuota dilacak dan pemindaian berhenti sebelum habis;
// "kosong karena kuota" tidak boleh disangka "nomor tidak ada".
const MAX_SCAN = 250;
const QUOTA_RESERVE = 80;
const SCAN_DEADLINE_MS = 25_000;
const SWEEP_BATCH = 8;

// Titik jangkar nyata (nomor 12 digit → jam cetak WIB). Fakta historis tetap,
// jadi tabel ini tidak pernah basi. Dipakai untuk mempersempit binary search.
export const TIKI_ANCHORS = [
  { n: 660001000000, ts: "2019-08-19 11:00:29" },
  { n: 660010000000, ts: "2020-07-27 16:49:45" },
  { n: 660021312345, ts: "2021-02-02 17:19:54" },
  { n: 660100000000, ts: "2025-12-04 18:03:53" },
  { n: 660105000000, ts: "2026-04-20 14:16:17" },
  { n: 660110000000, ts: "2026-09-03 16:01:00" },
  { n: 660113000000, ts: "2026-11-24 17:20:47" },
].map((a) => ({ n: a.n, ts: tikiEpoch(a.ts) }));

const NUMBER_MIN = 660001000000;
const NUMBER_MAX = 669999999999;

// ── JWT ────────────────────────────────────────────────
const b64url = (obj) =>
  Buffer.from(JSON.stringify(obj)).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

let _jwt = "";
let _jwtAt = 0;

function tikiToken() {
  const now = Math.floor(Date.now() / 1000);
  if (_jwt && Date.now() - _jwtAt < 240_000) return _jwt;
  const data = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ iat: now, exp: now + 300, sub: "tiki" })}`;
  const sig = crypto
    .createHmac("sha256", TIKI_SECRET)
    .update(data)
    .digest("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  _jwt = `${data}.${sig}`;
  _jwtAt = Date.now();
  return _jwt;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let _quota = { limit: null, remaining: null, at: 0 };

export function tikiQuota() {
  return { ..._quota };
}

function quotaError() {
  const error = new Error("Kuota permintaan TIKI habis. Coba lagi beberapa saat lagi (kuota 2.000 per window).");
  error.code = "QUOTA";
  return error;
}

function noteQuota(response) {
  const remaining = Number(response.headers.get("x-ratelimit-remaining"));
  const limit = Number(response.headers.get("x-ratelimit-limit"));
  if (Number.isFinite(remaining)) {
    _quota = { limit: Number.isFinite(limit) ? limit : _quota.limit, remaining, at: Date.now() };
  }
}

function formatWibDate(epoch) {
  if (!Number.isFinite(epoch)) return "-";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epoch));
  const part = (type) => parts.find((p) => p.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

// Satu nomor resi. null = nomor belum terpakai. Error = jaringan/server,
// JANGAN dianggap "kosong" (itu yang bikin hasil bolong tanpa ketahuan).
export async function tikiConnote(cnno, { attempts = 3 } = {}) {
  if (_quota.remaining !== null && _quota.remaining <= 0) throw quotaError();
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(TIKI_INFO_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "okhttp/4.9.2",
          Authorization: tikiToken(),
        },
        body: JSON.stringify({ cnno: String(cnno), member_code: "" }),
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 401 || response.status === 403) {
        _jwt = "";
        throw new Error(`TIKI menolak token (HTTP ${response.status})`);
      }
      noteQuota(response);
      if (!response.ok) throw new Error(`TIKI HTTP ${response.status}`);
      const data = await response.json().catch(() => null);
      if (!data || data.status !== 200) throw new Error(`TIKI membalas status ${data?.status ?? "?"}`);
      const item = Array.isArray(data.response) ? data.response[0] : null;
      // response kosong saat kuota sudah 0 = dibatasi, bukan "nomor belum ada".
      if (!item && _quota.remaining !== null && _quota.remaining <= 0) throw quotaError();
      return item || null;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(250 * attempt);
    }
  }
  throw lastError || new Error("Gagal menghubungi TIKI");
}

async function tikiTimestamp(cnno) {
  const item = await tikiConnote(cnno);
  return { item, ts: item ? tikiEpoch(item.sys_created_on) : null };
}

// ── Ujung data (nomor terakhir yang sudah terbit) ───────
let _tail = null; // { num, ts, at }

export async function tikiTail() {
  if (_tail && Date.now() - _tail.at < 30 * 60_000) return _tail;
  let lo = NUMBER_MIN;
  let hi = NUMBER_MAX;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const { item } = await tikiTimestamp(mid);
    if (item) lo = mid;
    else hi = mid;
  }
  const last = await tikiTimestamp(lo);
  _tail = { num: lo, ts: last.ts, at: Date.now() };
  return _tail;
}

const _boundaryCache = new Map(); // target epoch → nomor

// Nomor resi pertama yang jam cetaknya >= target (null kalau target di luar data).
export async function tikiFirstAtOrAfter(target) {
  if (_boundaryCache.has(target)) return _boundaryCache.get(target);
  const resolved = await _firstAtOrAfter(target);
  if (resolved) {
    if (_boundaryCache.size > 100) _boundaryCache.clear();
    _boundaryCache.set(target, resolved);
  }
  return resolved;
}

async function _firstAtOrAfter(target) {
  const below = [...TIKI_ANCHORS].filter((a) => a.ts < target).pop();
  if (!below) return null;

  const above = TIKI_ANCHORS.find((a) => a.ts >= target);
  let hi;
  let hiTs;
  if (above) {
    hi = above.n;
    hiTs = above.ts;
  } else {
    const tail = await tikiTail();
    if (!tail?.ts || tail.ts < target) return null;
    hi = tail.num;
    hiTs = tail.ts;
  }

  let lo = below.n;
  if (lo >= hi) return lo;

  // Tebak posisi dengan interpolasi (laju nomor stabil ±36.600/hari),
  // lalu selesaikan dengan binary search biasa. Hasil tidak bergantung tebakan.
  const guess = Math.min(
    hi - 1,
    Math.max(lo + 1, Math.round(lo + ((target - below.ts) / Math.max(1, hiTs - below.ts)) * (hi - lo))),
  );
  if (Number.isFinite(guess) && guess > lo && guess < hi) {
    const probe = await tikiTimestamp(guess);
    if (probe.item) {
      if (probe.ts >= target) hi = guess;
      else lo = guess;
    }
  }

  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const probe = await tikiTimestamp(mid);
    if (probe.item && probe.ts >= target) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// ── Jendela waktu (WIB, toleransi ±5 menit) ────────────
export function tikiWindow(date, timeRange) {
  const value = String(date || "").trim();
  const dayMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const monthMatch = value.match(/^(\d{4})-(\d{2})$/);

  let startMs;
  let endMs;
  if (dayMatch) {
    const [y, m, d] = dayMatch.slice(1).map(Number);
    if (!timeRange) {
      startMs = Date.parse(`${value}T00:00:00+07:00`);
      endMs = Date.parse(`${value}T23:59:59+07:00`);
    } else {
      const at = (minutes, second) =>
        Date.parse(`${value}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:${second}+07:00`);
      startMs = at(timeRange.start, "00");
      endMs = at(timeRange.end, "59");
    }
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  } else if (monthMatch) {
    const [y, m] = monthMatch.slice(1).map(Number);
    if (m < 1 || m > 12) return null;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    startMs = Date.parse(`${value}-01T00:00:00+07:00`);
    endMs = Date.parse(`${value}-${String(lastDay).padStart(2, "0")}T23:59:59+07:00`);
  } else {
    return null;
  }

  // Toleransi ±2 menit TIDAK boleh menyeberang batas hari/bulan: pencarian
  // "2026-11-20" tidak boleh menampilkan resi cetak 2026-11-19 23:55.
  const toleranceMs = TIME_TOLERANCE_MIN * 60_000;
  const boundaryStart = dayMatch ? Date.parse(`${value}T00:00:00+07:00`) : startMs;
  const boundaryEnd = dayMatch ? Date.parse(`${value}T23:59:59+07:00`) : endMs;
  return {
    start: Math.max(startMs - toleranceMs, boundaryStart),
    end: Math.min(endMs + toleranceMs, boundaryEnd),
    startMs,
    endMs,
    toleranceMinutes: TIME_TOLERANCE_MIN,
  };
}

function clampLimit(value, fallback = 20) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(100, Math.max(1, parsed));
}

// Cari resi yang DICETAK di jendela tanggal/jam. `startNumber` = lanjutkan
// pemindaian dari nomor terakhir (dipakai tombol "Lanjut").
export async function scanTikiWindow({
  date,
  timeRange = null,
  kota = "",
  limit = 20,
  startNumber = null,
  onlyFresh = false,
} = {}) {
  const window = tikiWindow(date, timeRange);
  if (!window) throw new Error("Tanggal harus YYYY-MM-DD atau YYYY-MM.");

  const startedAt = Date.now();
  const from = Number.isFinite(Number(startNumber)) && Number(startNumber) > 0
    ? Number(startNumber)
    : await tikiFirstAtOrAfter(window.start);

  if (!from) {
    const earliest = TIKI_ANCHORS[0];
    const latest = await tikiTail();
    const note = window.start < earliest.ts
      ? `TIKI belum punya data sedini ${date} (data pertama ${formatWibDate(earliest.ts)}).`
      : `TIKI baru punya data sampai ${formatWibDate(latest.ts)} — ${date} belum terbit.`;
    return { rows: [], scanned: 0, startNumber: null, nextStart: null, exhausted: true, window, note };
  }

  const rows = [];
  let scanned = 0;
  let gaps = 0;
  let cursor = from;
  let stoppedAtWindowEnd = false;
  const deadline = startedAt + SCAN_DEADLINE_MS;

  while (
    rows.length < limit &&
    scanned < MAX_SCAN &&
    Date.now() < deadline &&
    gaps < 300 &&
    (_quota.remaining === null || _quota.remaining > QUOTA_RESERVE)
  ) {
    const batch = [];
    for (let i = 0; i < SWEEP_BATCH; i++) batch.push(cursor + i);
    const items = await Promise.all(batch.map((num) => tikiConnote(num)));

    for (const item of items) {
      scanned++;
      cursor++;
      if (!item) {
        gaps++;
        continue;
      }
      gaps = 0;
      const epoch = tikiEpoch(item.sys_created_on);
      if (!epoch) continue;
      if (epoch > window.end) {
        stoppedAtWindowEnd = true;
        break;
      }
      if (epoch < window.start) continue;
      if (kota && !matchDestination(tikiAreaText(item), kota)) continue;
      if (onlyFresh && !isFreshTiki(item)) continue;
      rows.push(buildTikiResult(item));
      if (rows.length >= limit) break;
    }
    if (stoppedAtWindowEnd) break;
  }

  const quotaHit = _quota.remaining !== null && _quota.remaining <= QUOTA_RESERVE;
  const exhausted = stoppedAtWindowEnd;
  return {
    rows,
    scanned,
    startNumber: from,
    nextStart: exhausted ? null : cursor,
    exhausted,
    window,
    quota: tikiQuota(),
    elapsedMs: Date.now() - startedAt,
    note: quotaHit
      ? "Sisa kuota TIKI tinggal sedikit; pemindaian dihentikan. Coba lagi beberapa saat lagi."
      : rows.length === 0 && exhausted
      ? `Tidak ada resi yang DICETAK pada ${date}${timeRange ? " di jam itu" : ""}${kota ? ` tujuan ${kota}` : ""}.`
      : rows.length === 0
        ? `Dipindai ${scanned} nomor tapi belum ada yang cocok${kota ? ` untuk tujuan ${kota}` : ""}. Tekan Lanjut untuk meneruskan.`
        : "",
  };
}
