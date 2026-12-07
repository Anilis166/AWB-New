// ═══════════════════════════════════════════════════════════════
// build-tiki-area.mjs — bangun tabel KODE TARIF TIKI → KECAMATAN
//
// TIKI hanya membuka `destination_tariff_code` (mis. TGR62.00). Tidak ada
// lookup balik: semua varian endpoint area/tariff di my.tiki.id = 404,
// `area-tariff?code=` = 422, dan `/etc/CariDaerah/<nama>` sudah mati (menjawab
// halaman HTML situs). Satu-satunya jalan adalah pencarian NAMA:
//   https://tiki.id/api/area-tariff?term=<kecamatan> <kota>  → [{name,code}]
// Jadi tabel dibangun sekali dari daftar kecamatan resmi (wilayah.id).
//
// Dua pass:
//   1. pass kecamatan — "ciputat tangerang": nama harus SAMA PERSIS + kota cocok
//   2. pass kota      — "tangerang": kode level kota (Kota Tangerang/Makassar
//      memang satu kode untuk seluruh kota, TIKI tidak membedakan kecamatan)
// Pencocokan longgar dilarang: "benda" pernah cocok ke "BENDAHARA, ACEH TAMIANG"
// dan "ciledug" ke "CILEDUG, CIREBON" — kecamatan salah lebih buruk dari kosong.
//
// PENTING soal blokir: WAF tiki.id membalas **HTTP 403** kalau kueri terlalu
// rapat (dengan concurrency 5 + jeda 30 ms, blokir datang setelah ~600 kueri).
// 403 TIDAK BOLEH dianggap "nama tidak ditemukan". Skrip ini:
//   · satu permintaan sekaligus, jeda `--pace` ms (default 1200)
//   · 403/429 → jeda panjang lalu ulangi; kalau tetap diblokir, simpan cache
//     dan keluar dengan kode 3 (jalankan lagi nanti, otomatis melanjutkan)
//   · sentinel "pagedangan tangerang" → TGR62.00 dicek tiap 150 kueri, supaya
//     blokir senyap (200 dengan [] ) tidak direkam sebagai "tidak ada"
//
// Pakai:
//   node scripts/build-tiki-area.mjs                  # semua provinsi (resume)
//   node scripts/build-tiki-area.mjs --prov 36        # satu provinsi
//   node scripts/build-tiki-area.mjs --pace 2000      # lebih santai
//   node scripts/build-tiki-area.mjs --fresh          # buang cache, mulai dari nol
//   node scripts/build-tiki-area.mjs --report         # cetak isi cache saja
//
// Cache mentah: ~/.hermes/state/tiki-area-cache.json
// Output: public/tiki-area.js
// ═══════════════════════════════════════════════════════════════

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const WILAYAH = "https://wilayah.id/api";
const TIKI_AREA = "https://tiki.id/api/area-tariff";
const OUT = path.resolve("public/tiki-area.js");
const CACHE = path.join(os.homedir(), ".hermes/state/tiki-area-cache.json");
const SENTINEL = { term: "pagedangan tangerang", code: "TGR62.00" };

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => (flag(name) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const onlyProv = opt("prov", null);
const PACE_MS = Number(opt("pace", 1200));
const report = flag("report");
const fresh = flag("fresh");
const MAX_CHECKS = Number(opt("max", 0)) || Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROWSER_HEADERS = {
  Accept: "application/json, text/javascript, */*; q=0.01",
  "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://tiki.id/id/beranda",
  "X-Requested-With": "XMLHttpRequest",
};

class Blocked extends Error {}

let checksThisRun = 0;

// Satu kueri. Hasil: array baris, atau [] kalau benar-benar tidak ada.
// Blokir (403/429) → dianggap BUKAN jawaban: tunggu, ulangi, lalu menyerah.
async function search(term) {
  let wait = 30_000;
  for (let attempt = 0; attempt < 9; attempt++) {
    let res;
    try {
      res = await fetch(`${TIKI_AREA}?term=${encodeURIComponent(term)}`, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      console.error(`jaringan gagal (${error.message}), tunggu ${wait / 1000}s`);
      await sleep(wait);
      wait = Math.min(wait * 2, 300_000);
      continue;
    }
    if (res.status === 403 || res.status === 429) {
      console.error(`diblokir (HTTP ${res.status}), tunggu ${wait / 1000}s`);
      await sleep(wait);
      wait = Math.min(wait * 2, 300_000);
      continue;
    }
    if (!res.ok) {
      console.error(`HTTP ${res.status} untuk "${term}", ulangi`);
      await sleep(Math.min(wait, 60_000));
      continue;
    }
    const text = await res.text();
    if (text.trim().startsWith("<")) {
      console.error("jawaban HTML (bukan JSON) — anggap diblokir");
      await sleep(wait);
      wait = Math.min(wait * 2, 300_000);
      continue;
    }
    try {
      return JSON.parse(text);
    } catch {
      console.error(`JSON rusak untuk "${term}", ulangi`);
      await sleep(Math.min(wait, 60_000));
    }
  }
  throw new Blocked("tiki.id menolak permintaan area-tariff");
}

let _sinceCheck = 0;
// Sentinel: buktikan pencarian masih benar-benar dilayani.
async function probeSentinel() {
  const rows = await search(SENTINEL.term);
  if (!Array.isArray(rows) || !rows.some((r) => r.code === SENTINEL.code)) {
    throw new Blocked(`sentinel gagal (${JSON.stringify(rows).slice(0, 120)})`);
  }
  _sinceCheck = 0;
}

async function call(term) {
  if (_sinceCheck >= 150) await probeSentinel();
  if (checksThisRun >= MAX_CHECKS) throw new Blocked("batas --max tercapai");
  await sleep(PACE_MS);
  checksThisRun++;
  _sinceCheck++;
  return search(term);
}

async function getJson(url, attempts = 4) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": BROWSER_HEADERS["User-Agent"] },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) return null;
      return await res.json();
    } catch (error) {
      last = error;
      await sleep(500 * i);
    }
  }
  throw last;
}

// Normalisasi nama: buang keterangan dalam tanda kurung, gelar wilayah, tanda baca.
function norm(text) {
  return String(text ?? "")
    .toUpperCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(KAB\.?|KABUPATEN|KOTA|ADM\.?|ADMINISTRASI|KEC\.?|KECAMATAN)\b/g, " ")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function shortRegency(name) {
  return String(name ?? "")
    .replace(/^(Kabupaten|Kota Administrasi|Kota|Kab\.)\s+/i, "")
    .trim();
}

function splitTikiName(raw) {
  const [namePart = "", cityPart = ""] = String(raw || "").split(",");
  return { namePart: norm(namePart), cityPart: norm(cityPart) };
}

function emptyCache() {
  return { version: 3, checks: {}, regencies: {}, queries: 0, hits: 0, updatedAt: null };
}

function loadCache() {
  if (fresh || !fs.existsSync(CACHE)) return emptyCache();
  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    if (parsed.version !== 3) return emptyCache(); // cache lama (tersentuh 403) dibuang
    return parsed;
  } catch {
    return emptyCache();
  }
}

function saveCache(cache) {
  cache.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(cache));
}

// Cocok hanya kalau nama SAMA PERSIS dan kota cocok (atau, di pass kota,
// nama = nama kota itu sendiri).
async function lookup(term, { name, city, allowCityName = false }) {
  const rows = await call(term);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row?.code) continue;
    const { namePart, cityPart } = splitTikiName(row.name);
    if (namePart !== name) continue;
    if (allowCityName && namePart === city) return { code: row.code, raw: row.name };
    if (cityPart === city) return { code: row.code, raw: row.name };
  }
  return null;
}

async function main() {
  const cache = loadCache();

  if (report) {
    const done = Object.keys(cache.checks).length;
    const hit = Object.values(cache.checks).filter(Boolean).length;
    console.error(
      `cache: ${done} kecamatan diperiksa (${hit} dapat kode), ${Object.keys(cache.regencies).length} kab/kota, ` +
        `${cache.queries} kueri, terakhir ${cache.updatedAt || "-"}`,
    );
    writeTable(cache);
    return;
  }

  const provinces = (await getJson(`${WILAYAH}/provinces.json`)).data;
  // Urut prioritas: provinsi dengan volume kiriman besar didahulukan supaya
  // tabel berguna walau crawl belum selesai.
  const PRIORITY = ["31", "32", "33", "35", "36", "34", "12", "21", "13", "16", "14", "18", "51", "52", "53", "73", "74", "75", "76", "62", "63", "64", "11", "61"];
  const rank = (code) => {
    const index = PRIORITY.indexOf(code);
    return index === -1 ? PRIORITY.length : index;
  };
  const targets = (onlyProv ? provinces.filter((p) => p.code === onlyProv) : provinces)
    .slice()
    .sort((a, b) => rank(a.code) - rank(b.code));

  let stopReason = "";
  try {
    for (const prov of targets) {
      const regencies = (await getJson(`${WILAYAH}/regencies/${prov.code}.json`)).data;
      for (const reg of regencies) {
        const regShort = shortRegency(reg.name);
        const cityNorm = norm(regShort);

        // Pass kota (sekaligus bukti nama kota ada di TIKI).
        if (!(reg.code in cache.regencies)) {
          const cityHit = await lookup(cityNorm, { name: cityNorm, city: cityNorm, allowCityName: true });
          cache.queries++;
          if (cityHit) cache.hits++;
          cache.regencies[reg.code] = {
            regency: reg.name,
            province: prov.name,
            short: regShort,
            code: cityHit?.code || null,
            raw: cityHit?.raw || null,
          };
          saveCache(cache);
        }

        let districts = [];
        try {
          districts = (await getJson(`${WILAYAH}/districts/${reg.code}.json`)).data || [];
        } catch (error) {
          console.error(`gagal ambil kecamatan ${reg.code}: ${error.message}`);
          continue;
        }

        let hit = 0;
        for (const kec of districts) {
          const kecNorm = norm(kec.name);
          if (!kecNorm) continue;
          const key = `${reg.code}|${kecNorm}`;
          if (key in cache.checks) {
            if (cache.checks[key]) hit++;
            continue;
          }
          const found =
            (await lookup(`${kecNorm} ${cityNorm}`, { name: kecNorm, city: cityNorm })) ||
            (await lookup(kecNorm, { name: kecNorm, city: cityNorm }));
          cache.queries++;
          if (found) cache.hits++;
          cache.checks[key] = found ? { kec: kec.name, code: found.code, raw: found.raw } : null;
          if (found) hit++;
          saveCache(cache);
        }
        console.error(`${reg.code} ${reg.name}: ${hit}/${districts.length} kecamatan berkode`);
        // Tulis tabel tiap kab/kota supaya cakupan terus bertambah walau crawl
        // belum selesai (dan tidak hilang kalau proses dimatikan).
        writeTable(cache);
      }
    }
    console.log("selesai semua provinsi");
  } catch (error) {
    if (!(error instanceof Blocked)) throw error;
    stopReason = error.message;
    console.error(`DIHENTIKAN: ${stopReason}. Cache tersimpan — jalankan lagi nanti untuk melanjutkan.`);
  }

  writeTable(cache);
  if (stopReason) process.exitCode = 3;
}

function writeTable(cache) {
  const byCode = new Map();
  const add = (code, row) => {
    if (!code) return;
    if (!byCode.has(code)) byCode.set(code, new Map());
    byCode.get(code).set(`${norm(row.kec)}|${norm(row.city)}`, row);
  };

  for (const [key, found] of Object.entries(cache.checks)) {
    if (!found) continue;
    const regCode = key.split("|")[0];
    const reg = cache.regencies[regCode];
    if (!reg) continue;
    add(found.code, { kec: found.kec, city: splitTikiName(found.raw).cityPart || norm(reg.short), prov: reg.province });
  }
  for (const reg of Object.values(cache.regencies)) {
    if (!reg.code) continue;
    add(reg.code, { kec: "", city: splitTikiName(reg.raw || "").namePart || norm(reg.short), prov: reg.province });
  }

  const table = {};
  let exact = 0;
  let cityLevel = 0;
  for (const [code, bucket] of [...byCode.entries()].sort()) {
    const rows = [...bucket.values()];
    const denganKec = rows.filter((r) => r.kec);
    const kecamatan = new Set(denganKec.map((r) => norm(r.kec)));
    const refer = denganKec[0] || rows[0];
    const kota = titleCase(refer.city);
    if (denganKec.length > 0 && kecamatan.size === 1) {
      table[code] = { kec: titleCase(refer.kec), kota, prov: refer.prov };
      exact++;
    } else {
      // Satu kode dipakai beberapa kecamatan atau hanya level kota
      // (mis. UPG01.00/TGR01.00): kecamatan tidak boleh ditebak.
      table[code] = { kec: "", kota, prov: refer.prov };
      cityLevel++;
    }
  }

  const body = `// Dibangun oleh scripts/build-tiki-area.mjs — JANGAN diedit manual.
// Kode tarif tujuan TIKI → wilayah. \`kec\` kosong = kode dipakai beberapa
// kecamatan atau hanya level kota (TIKI tidak membedakan), jadi kecamatan
// tidak boleh ditebak.
// ${new Date().toISOString()} · ${Object.keys(table).length} kode · ${exact} spesifik kecamatan · ${cityLevel} level kota
export const TIKI_AREA = ${JSON.stringify(table, null, 0)};
`;
  fs.writeFileSync(OUT, body);
  console.log(
    `tabel: ${Object.keys(table).length} kode (${exact} kecamatan spesifik, ${cityLevel} level kota) → ${OUT} (${(
      body.length / 1024
    ).toFixed(0)} KB)`,
  );
}

function titleCase(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

main().catch((error) => {
  console.error("gagal:", error);
  process.exit(1);
});
