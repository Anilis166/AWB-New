// scripts/spx-crawler.mjs — crawler SPX gaya AWB-siCepat: pindai terus di latar,
// simpan hasil ke Upstash Redis supaya web bisa menampilkan match secara instan.
//
// Dijalankan cron tiap 5 menit (no_agent). Sekali jalan menyapu sejumlah serial
// di satu blok (prefix), lalu menulis cache per tanggal: spx:day:YYYY-MM-DD.
//
// Baris cache (array, hemat bytes):
//   [awb, cetakOrNull, terakhir, status, tujuan, alamat, [jam checkpoint...]]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatSpxDateTime, humanizeSpxStatus, findSpxPrintCheckpoint } from "../public/spx-data.js";

const APP = process.env.SPX_APP_URL || "https://spx-jingpro.vercel.app";
const UPSTASH_URL = process.env.UPSTASH_URL || "https://normal-louse-172843.upstash.io";
const UPSTASH_TOKEN = process.env.UPSTASH_TOKEN || "gQAAAAAAAqMrAAIgcDE1OWU5Mjc3YmJlZmI0MGZkOTY2YWMxZDUzNGYzZDYyNw";
const STATE = process.env.SPX_CRAWL_STATE || path.join(os.homedir(), ".hermes", "state", "spx-crawler.json");
const ANCHOR = process.env.SPX_ANCHOR || "069999";
const SERIALS = Number(process.env.SPX_CRAWL_SERIALS || 2400);
const CONC = Number(process.env.SPX_CRAWL_CONC || 8);
const RECENT_DAYS = Number(process.env.SPX_CRAWL_RECENT_DAYS || 3);
const DAY_TTL = Number(process.env.SPX_CRAWL_DAY_TTL || 14 * 86400);
const LOG = process.env.SPX_CRAWL_VERBOSE === "1";

function log(...args) {
  if (LOG) console.error(...args);
}

async function redis(...args) {
  const response = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args.map((value) => String(value))),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`upstash HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(`upstash: ${payload.error}`);
  return payload.result;
}

function currentMonthWib() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const part = (type) => parts.find((value) => value.type === type)?.value || "";
  return `${part("year")}-${part("month")}`;
}

function todayWib() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type) => parts.find((value) => value.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE, "utf8"));
    return {
      blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
      cursor: parsed.cursor && typeof parsed.cursor === "object" ? parsed.cursor : {},
      days: parsed.days && typeof parsed.days === "object" ? parsed.days : {},
      published: parsed.published && typeof parsed.published === "object" ? parsed.published : {},
      meta: parsed.meta && typeof parsed.meta === "object" ? parsed.meta : {},
    };
  } catch {
    return { blocks: [], cursor: {}, days: {}, published: {}, meta: {} };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
}

// Blok yang dipindai: bulan berjalan kalau ada, kalau tidak batch terbaru.
async function refreshBlocks(state) {
  const month = currentMonthWib();
  const candidates = new Set(state.blocks);
  try {
    const response = await fetch(`${APP}/api/spx-batches?month=${month}&anchor=${ANCHOR}`, { signal: AbortSignal.timeout(60000) });
    const payload = await response.json();
    if (payload?.ok) {
      for (const prefix of payload.prefixes || []) candidates.add(prefix);
      if (payload.newest?.prefix) candidates.add(payload.newest.prefix);
      state.meta.newestMonth = payload.newest?.month || state.meta.newestMonth || "";
      state.meta.targetMonth = month;
    }
  } catch (error) {
    log("refreshBlocks gagal:", error.message);
  }
  if (candidates.size === 0) candidates.add(ANCHOR);
  state.blocks = [...candidates].slice(-12);
}

async function trackOne(awb) {
  const response = await fetch(`${APP}/api/spx-track?awb=${encodeURIComponent(awb)}`, { signal: AbortSignal.timeout(20000) });
  if (response.status !== 200) return null;
  const payload = await response.json();
  return payload?.result || null;
}

function buildDayRows(result, days) {
  const records = Array.isArray(result?.records) ? result.records : [];
  if (records.length === 0) return;
  const print = findSpxPrintCheckpoint(records);
  const printText = print ? `${print.dateTime.date} ${print.dateTime.time}` : null;
  const latest = records[0];
  const latestDateTime = formatSpxDateTime(latest.actual_time);
  const status = humanizeSpxStatus(latest.status_raw || latest.status);
  const destination = result.destination || {};
  const perDay = new Map();
  for (const record of records) {
    const dateTime = formatSpxDateTime(record.actual_time ?? record.timestamp);
    if (!dateTime) continue;
    if (!perDay.has(dateTime.date)) perDay.set(dateTime.date, []);
    const times = perDay.get(dateTime.date);
    if (!times.includes(dateTime.time)) times.push(dateTime.time);
  }
  for (const [date, times] of perDay) {
    if (!days[date]) days[date] = {};
    days[date][result.resi] = [
      result.resi,
      printText,
      latestDateTime ? `${latestDateTime.date} ${latestDateTime.time}` : "",
      status,
      destination.name || "",
      destination.address || "",
      times.sort(),
    ];
  }
}

// Tulis cache per hari ke Redis. Hari baru selalu ditulis; hari yang masih
// "baru" (RECENT_DAYS) ditulis ulang tiap run; hari lama hanya kalau belum ada.
async function publishDays(state) {
  const today = todayWib();
  const recent = new Set();
  for (let offset = 0; offset < RECENT_DAYS; offset++) {
    const date = new Date(`${today}T00:00:00+07:00`);
    date.setDate(date.getDate() - offset);
    recent.add(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(date));
  }
  let written = 0;
  let bytes = 0;
  for (const [date, rows] of Object.entries(state.days)) {
    const list = Object.values(rows);
    if (list.length === 0) continue;
    const previous = state.published[date] || 0;
    const mustWrite = !previous || recent.has(date) || list.length > previous * 1.2 + 20;
    if (!mustWrite) continue;
    const body = JSON.stringify(list);
    await redis("SET", `spx:day:${date}`, body, "EX", DAY_TTL);
    state.published[date] = list.length;
    written++;
    bytes += body.length;
  }
  return { written, bytes };
}

async function main() {
  const state = loadState();
  await refreshBlocks(state);

  // Pilih blok dengan progres paling sedikit supaya rotasi merata.
  const blocks = state.blocks.filter((prefix) => /^\d{6}$/.test(prefix));
  if (blocks.length === 0) return { quiet: true };
  blocks.sort((a, b) => (state.cursor[a] || 0) - (state.cursor[b] || 0));
  const prefix = blocks[0];
  const start = Number(state.cursor[prefix] || 0) % 100000;

  let scanned = 0;
  let valid = 0;
  let index = 0;
  const worker = async () => {
    while (index < SERIALS) {
      const offset = index++;
      const serial = (start + offset) % 100000;
      const awb = `SPXID${prefix}${String(serial).padStart(5, "0")}B`;
      try {
        const result = await trackOne(awb);
        scanned++;
        if (result) {
          valid++;
          buildDayRows(result, state.days);
        }
      } catch {
        scanned++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONC, SERIALS) }, worker));

  state.cursor[prefix] = (start + SERIALS) % 100000;
  const { written, bytes } = await publishDays(state);
  state.meta = {
    ...state.meta,
    lastRun: new Date().toISOString(),
    prefix,
    cursor: state.cursor[prefix],
    scanned: (state.meta.scanned || 0) + scanned,
    valid: (state.meta.valid || 0) + valid,
    days: Object.keys(state.days).length,
    rows: Object.values(state.days).reduce((total, rows) => total + Object.keys(rows).length, 0),
  };
  await redis("SET", "spx:meta", JSON.stringify(state.meta), "EX", 7 * 86400);
  saveState(state);

  if (LOG) console.log(JSON.stringify({ prefix, start, scanned, valid, written, bytes, meta: state.meta }));
  return { quiet: true };
}

main().catch((error) => {
  console.error(`crawler error: ${error.message}`);
  process.exit(0); // jangan bikin cron berisik/error tiap 5 menit
});
