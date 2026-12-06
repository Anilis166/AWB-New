// scripts/check-spx-batch.mjs — pemantau batch resi SPX (dipakai cron).
// Mencetak pesan HANYA kalau batch bulan target sudah terbit, supaya cron
// tidak berisik. Contoh pakai manual:
//   node scripts/check-spx-batch.mjs            # bulan berjalan (WIB)
//   node scripts/check-spx-batch.mjs 2026-11    # bulan tertentu
//   SPX_FORCE=1 node scripts/check-spx-batch.mjs 2026-11   # paksa laporkan
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.SPX_BASE_URL || "https://spx-jingpro.vercel.app";
const ANCHOR = process.env.SPX_ANCHOR || "069999";
const STATE = process.env.SPX_BATCH_STATE || path.join(os.homedir(), ".hermes", "state", "spx-batch-watch.json");
const TIMEOUT_MS = 90000;

function currentMonthWib() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const part = (type) => parts.find((value) => value.type === type)?.value || "";
  return `${part("year")}-${part("month")}`;
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
  } catch (error) {
    console.error(`state gagal ditulis: ${error.message}`);
  }
}

const month = /^\d{4}-\d{2}$/.test(process.argv[2] || "") ? process.argv[2] : currentMonthWib();
const force = process.env.SPX_FORCE === "1";

try {
  const response = await fetch(
    `${BASE}/api/spx-batches?month=${encodeURIComponent(month)}&anchor=${encodeURIComponent(ANCHOR)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  const payload = await response.json();
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || `HTTP ${response.status}`);

  const prefixes = payload.prefixes || [];
  const newest = payload.newest || null;
  if (prefixes.length === 0) {
    // Belum ada batch. Diam kalau SPX sempat menolak sebagian probe, karena
    // hasil "tidak ada" seperti itu belum bisa dipercaya.
    if (payload.complete === false) {
      console.error(`belum bisa dipastikan untuk ${month} (decisive ${payload.decisive ?? "?"})`);
    }
    process.exit(0);
  }

  const state = readState();
  const already = Boolean(state.alerted?.[month]);
  if (already && !force) process.exit(0);

  console.log(
    [
      `Batch resi SPX untuk ${month} sudah terbit — prefix ${prefixes.join(", ")}.`,
      newest ? `Contoh cetak: ${newest.date} ${newest.time} (${newest.prefix}).` : "",
      `Cari tanggal ${month} di ${BASE} sekarang: isi TANGGAL, biarkan RENTANG kosong, klik 🔍 Lacak — batch-nya ketemu otomatis.`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  state.alerted = { ...(state.alerted || {}), [month]: new Date().toISOString() };
  writeState(state);
} catch (error) {
  // Gangguan jaringan/API bukan berita; catat ke stderr saja (tidak dikirim).
  console.error(`cek batch ${month} gagal: ${error.message}`);
}
