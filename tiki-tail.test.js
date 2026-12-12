// ═══════════════════════════════════════════════════════════
// tiki-tail.test.js — ujung data (tail) TIKI + kasus "TIKI buta"
//
// Regresi yang dijaga:
//  1. Kalau TIKI membalas `response: []` untuk SEMUA nomor (kuota per-IP /
//     pembatasan sementara), server tidak boleh menyimpulkan "data sampai -"
//     lalu meng-cache-nya 30 menit; harus gagal terang-terangan.
//  2. Tail yang sehat harus ditemukan tanpa menyapu 1e10 nomor.
//  3. Tanggal yang belum berjalan tidak boleh memanggil TIKI sama sekali.
// ═══════════════════════════════════════════════════════════
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { tikiEpoch } from "./public/tiki-data.js";

const ANCHOR_NUM = 660113000000;
const ANCHOR_TS = tikiEpoch("2026-11-24 17:20:47");
const REAL_TAIL = 660113701750;
const PER_DAY = (REAL_TAIL - ANCHOR_NUM) / ((tikiEpoch("2026-12-12 14:30:54") - ANCHOR_TS) / 86_400_000);

function wib(epoch) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epoch));
  const p = (t) => parts.find((x) => x.type === t)?.value || "";
  return `${p("year")}-${p("month")}-${p("day")} ${p("hour")}:${p("minute")}:${p("second")}`;
}

// Server TIKI tiruan. mode "blind" = semua nomor dijawab kosong (TIKI menolak),
// mode "ok" = nomor s/d REAL_TAIL ada, di atasnya kosong.
function startStub(mode, { tailNum = REAL_TAIL, tailTs = null } = {}) {
  const tailEpoch =
    tailTs !== null ? tikiEpoch(tailTs) : ANCHOR_TS + Math.round((tailNum - ANCHOR_NUM) * (86_400_000 / PER_DAY));
  const perNumber = (tailEpoch - ANCHOR_TS) / Math.max(1, tailNum - ANCHOR_NUM);
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const cnno = Number(JSON.parse(body || "{}").cnno);
      const headers = {
        "content-type": "application/json",
        "x-ratelimit-limit": "2000",
        "x-ratelimit-remaining": "1900",
      };
      const exists = mode === "ok" && Number.isFinite(cnno) && cnno >= 660001000000 && cnno <= tailNum;
      if (!exists) {
        res.writeHead(200, headers);
        return res.end(JSON.stringify({ status: 200, response: [] }));
      }
      const created = wib(ANCHOR_TS + Math.round((cnno - ANCHOR_NUM) * perNumber));
      res.writeHead(200, headers);
      return res.end(
        JSON.stringify({
          status: 200,
          response: [
            {
              cnno: String(cnno),
              sys_created_on: created,
              destination_tariff_code: "CGK01.00",
              destination_city_name: "DKI Jakarta",
              consignee_address: "DKI Jakarta",
              consignor_name: "PENGIRIM",
              consignee_name: "PENERIMA",
              product: "REG",
              weight: 1,
              history: [{ entry_date: created, status: "MDE 01", entry_name: "Data Entry", entry_place: "CGK" }],
            },
          ],
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/info` }));
  });
}

async function loadModule(url, tag) {
  process.env.TIKI_INFO_URL = url;
  return import(`./api/_tiki.js?${tag}`);
}

test("TIKI buta (semua kosong): gagal jelas, bukan 'data sampai -'", async () => {
  const { server, url } = await startStub("blind");
  try {
    const mod = await loadModule(url, "blind");
    await assert.rejects(
      () => mod.tikiTail({ force: true }),
      (error) => error.code === "BLIND" && /tidak membalas resi/.test(error.message),
    );
    // Tail rusak tidak boleh tersimpan: panggilan berikutnya tetap error, bukan "-".
    await assert.rejects(() => mod.scanTikiWindow({ date: "2026-12-11", timeRange: { start: 60, end: 120 } }));
  } finally {
    server.close();
  }
});

test("tanggal yang belum berjalan tidak memanggil TIKI", async () => {
  const { server, url } = await startStub("blind");
  try {
    const mod = await loadModule(url, "future");
    const result = await mod.scanTikiWindow({ date: "2027-01-01" });
    assert.equal(result.rows.length, 0);
    assert.equal(result.scanned, 0);
    assert.match(result.note, /belum berjalan/);
  } finally {
    server.close();
  }
});

test("tail sehat ditemukan tanpa menyapu seluruh rentang nomor", async () => {
  const { server, url } = await startStub("ok");
  try {
    const mod = await loadModule(url, "ok");
    const tail = await mod.tikiTail({ force: true });
    assert.equal(tail.num, REAL_TAIL);
    assert.ok(Number.isFinite(tail.ts));
    // Tebakan harus di ATAS ujung data nyata, supaya batas atas pencarian tidak menutup data baru.
    assert.ok(mod.tikiTailEstimate() >= REAL_TAIL);

    const result = await mod.scanTikiWindow({ date: "2026-12-11", timeRange: { start: 60, end: 90 } });
    assert.ok(result.rows.length > 0, "harus ada resi cetak 01:00-01:30");
    assert.ok(!String(result.note || "").includes("sampai -"));
    for (const row of result.rows) assert.equal(row.createdDate, "2026-12-11");
  } finally {
    server.close();
  }
});

test("cache ujung data basi tidak boleh bilang 'belum terbit' dengan '-'", async () => {
  // TIKI berhenti terbit 2026-12-11 10:00; user mencari jam 10:05 hari itu.
  const { server, url } = await startStub("ok", { tailNum: 660113600000, tailTs: "2026-12-11 10:00:00" });
  try {
    const mod = await loadModule(url, "stale");
    await mod.tikiTail({ force: true });
    // Target lebih baru dari ujung data yang di-cache → tail disegarkan paksa,
    // dan kalau TIKI tetap belum punya, pesannya memakai jam nyata (bukan "-").
    const result = await mod.scanTikiWindow({ date: "2026-12-11", timeRange: { start: 10 * 60 + 5, end: 10 * 60 + 30 } });
    assert.match(String(result.note), /belum terbit/);
    assert.ok(!String(result.note).includes("sampai -"));
    assert.match(String(result.note), /2026-12-11 10:00/);
  } finally {
    server.close();
  }
});

test("jam masih berjalan: hasil kosong belum final (boleh Lanjut)", async () => {
  const { server, url } = await startStub("ok");
  try {
    const mod = await loadModule(url, "running");
    const nowDay = wib(Date.now()).slice(0, 10);
    const result = await mod.scanTikiWindow({ date: nowDay, timeRange: { start: 0, end: 1439 } });
    assert.ok(!String(result.note || "").includes("sampai -"));
    if (result.rows.length === 0) assert.equal(result.exhausted, false);
  } finally {
    server.close();
  }
});
