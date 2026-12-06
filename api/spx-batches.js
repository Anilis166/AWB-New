// /api/spx-batches.js — cari batch (prefix) resi SPX untuk satu bulan cetak.
//
// Nomor resi SPX = SPXID + 6 digit prefix + 5 digit serial + B. Prefix adalah
// blok 100.000 nomor yang isinya resi cetak dalam satu bulan (mis. 06xxxx =
// November 2026, 05xxxx = November 2025). Blok baru muncul di keluarga prefix
// berikutnya, jadi batch sebuah bulan bisa ditemukan dengan mengetes beberapa
// nomor per blok — user tidak perlu tahu prefix-nya.
//
// GET /api/spx-batches?month=2026-11&anchor=069999
//   → { ok, month, prefixes: ["069999"], newest: { prefix, month, date, time },
//       samples: [{ prefix, month }], probes }
//
// prefixes kosong = SPX belum menerbitkan resi cetak untuk bulan itu.

import { findSpxPrintCheckpoint } from "../public/spx-data.js";

const SPX_BASE = "https://spx.co.id";
const ORDER_INFO_URL = `${SPX_BASE}/shipment/order/open/order/get_order_info`;

// Blok terisi ±40%, jadi 4 nomor acak per blok ≈ 87% yakin blok itu terisi.
// Sampel bulan diambil dari beberapa blok per keluarga, jadi satu blok yang
// meleset tidak membuat kesimpulan salah.
const ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 12000;
const DEADLINE_MS = Number(process.env.SPX_BATCH_DEADLINE_MS || 30000);
const MAX_PROBES = 26;
const FAMILY_OFFSETS = [0, 2000, 4000, 6000, 8000, 9999];

const p6 = (value) => String(value).padStart(6, "0");
const pad5 = (value) => String(value).padStart(5, "0");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

// Satu nomor → detail SPX. `unknown: true` = SPX menolak/gagal menjawab
// (throttle/jaringan), jadi blok itu tidak boleh dianggap kosong.
async function probePrefix(prefix, signal, deadline) {
  let miss = 0;
  let unknown = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (Date.now() > deadline) break;
    if (attempt > 0) await sleep(30 + attempt * 40);
    const awb = `SPXID${prefix}${pad5(Math.floor(Math.random() * 100000))}B`;
    try {
      const response = await fetch(
        `${ORDER_INFO_URL}?spx_tn=${encodeURIComponent(awb)}&language_code=id`,
        {
          headers: {
            accept: "application/json, text/plain, */*",
            "accept-language": "id-ID,id;q=0.9",
            referer: `${SPX_BASE}/m/tracking-detail/${encodeURIComponent(awb)}`,
            "user-agent":
              "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        },
      );
      // 404 = nomor ini belum dipakai, bukan berarti blok kosong.
      if (response.status === 404) {
        miss++;
        continue;
      }
      if (!response.ok) {
        unknown = true;
        continue;
      }
      const payload = await response.json();
      if (payload?.retcode !== 0) {
        if (payload?.retcode === 2) miss++;
        else unknown = true;
        continue;
      }
      const records = payload?.data?.sls_tracking_info?.records;
      if (!Array.isArray(records) || records.length === 0) {
        miss++;
        continue;
      }
      const print = findSpxPrintCheckpoint(records);
      if (!print) {
        miss++;
        continue;
      }
      return {
        ok: true,
        prefix,
        awb,
        month: print.dateTime.date.slice(0, 7),
        date: print.dateTime.date,
        time: print.dateTime.time,
      };
    } catch {
      unknown = true;
    }
  }
  return { ok: false, prefix, unknown: unknown && miss === 0 };
}

// Prefix tahun di data SPX: 2026 → 06xxxx, 2025 → 05xxxx. Batch bulan baru
// bisa muncul di keluarga tahun yang sama (blok paling atas) atau di keluarga
// tahun berikutnya, jadi keduanya dicicipi.
function candidatePrefixes(month, anchor) {
  const year = Number(month.slice(0, 4));
  const family = Math.max(0, (year - 2020) * 10000);
  const nextFamily = Math.max(0, (year - 2020 + 1) * 10000);
  const values = new Set();
  for (const offset of FAMILY_OFFSETS) {
    values.add(family + offset);
    if (nextFamily <= 999999) values.add(nextFamily + offset);
  }
  for (let down = 0; down <= 3; down++) values.add(Math.max(0, anchor - down));
  return [...values]
    .filter((value) => value >= 0 && value <= 999999)
    .map(p6);
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
    return res.status(204).end();
  }
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Method not allowed" });

  const month = String(req.query?.month || "").trim();
  const anchorRaw = String(req.query?.anchor || "069999").trim();

  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ ok: false, error: "month harus YYYY-MM." });
  }
  if (!/^\d{6}$/.test(anchorRaw)) {
    return res.status(400).json({ ok: false, error: "anchor harus 6 digit." });
  }

  const controller = new AbortController();
  const deadline = Date.now() + DEADLINE_MS;
  const startedAt = Date.now();
  const samples = [];
  let probes = 0;
  let decisive = 0;

  try {
    for (const prefix of candidatePrefixes(month, Number(anchorRaw))) {
      if (probes >= MAX_PROBES || Date.now() > deadline) break;
      let result = await probePrefix(prefix, controller.signal, deadline);
      probes++;
      if (!result.ok && result.unknown) {
        await sleep(250);
        if (probes < MAX_PROBES && Date.now() < deadline) {
          result = await probePrefix(prefix, controller.signal, deadline);
          probes++;
        }
      }
      // Decisive = SPX benar-benar menjawab (terisi atau 404 semua nomornya).
      if (result.ok || !result.unknown) decisive++;
      if (result.ok) samples.push({ prefix: result.prefix, month: result.month, date: result.date, time: result.time });
    }

    const newest = samples
      .slice()
      .sort((a, b) => (a.month === b.month ? b.prefix.localeCompare(a.prefix) : b.month.localeCompare(a.month)))[0] || null;
    const prefixes = samples
      .filter((sample) => sample.month === month)
      .sort((a, b) => b.prefix.localeCompare(a.prefix))
      .slice(0, 3)
      .map((sample) => sample.prefix);

    return res.status(200).json({
      ok: true,
      month,
      prefixes,
      newest,
      samples,
      // <8 blok yang terjawab jelas = "tidak ada batch" belum bisa dipastikan.
      complete: decisive >= 8,
      decisive,
      probes,
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message || "SPX API unavailable" });
  }
}
