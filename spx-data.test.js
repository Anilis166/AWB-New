import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSpxResult,
  buildSpxScanJobs,
  countSpxSerials,
  deriveSpxDestination,
  formatSpxAddress,
  formatSpxAwb,
  findSpxCreation,
  findSpxPrintCheckpoint,
  humanizeSpxStatus,
  isFreshSpxEntry,
  iterateSpxAwbSerials,
  matchSpxCheckpoint,
  matchSpxCreation,
  parseSpxAwbList,
  parseSpxSerialRanges,
  spxAwbFromSerial,
} from "./public/spx-data.js";

test("parses known SPX AWBs from pasted lines and deduplicates them", () => {
  assert.deepEqual(
    parseSpxAwbList("SPXID001B\nspxid001b, 002B; SPXID003B"),
    ["SPXID001B", "002B", "SPXID003B"],
  );
});

test("returns no AWBs for empty input", () => {
  assert.deepEqual(parseSpxAwbList(" \n\t "), []);
});

test("formats a numeric SPX suffix and preserves a complete SPX AWB", () => {
  assert.equal(formatSpxAwb("001B"), "SPXID001B");
  assert.equal(formatSpxAwb("spxid001b"), "SPXID001B");
});

test("maps live SPX tracking into the shared result-card format", () => {
  const address = "Kec. Cikarang Barat, Kabupaten Bekasi, Jawa Barat";
  const tracking = new Map([["SPXID001B", {
    waybill_id: "SPXID001B",
    sls_tn: "ID123456789",
    latest_status: "Dalam perjalanan",
    latest_checkpoint_date: "2026-11-21T03:30:00.000Z",
    latest_note: "Paket diproses",
    destination: { name: "Cikarang DC", address, area: `Cikarang DC, ${address}`, raw: "" },
    records: [{
      actual_time: "2026-11-21T03:30:00.000Z",
      status: "Dalam perjalanan",
      description: "Paket diproses",
      location_name: "Cikarang DC",
      location_address: address,
    }],
  }]]);
  const result = buildSpxResult("spxid001b", tracking);
  assert.equal(result.status, "Dalam perjalanan");
  assert.equal(result.tanggal, "2026-11-21");
  assert.equal(result.jam, "10:30");
  assert.equal(result.lastUpdate, "2026-11-21 10:30");
  assert.equal(result.receiver, "-");
  assert.equal(result.trackingNote, "Paket diproses");
  assert.equal(result.destination, "Cikarang DC");
  assert.equal(result.destinationAddress, address);
  assert.equal(result.orderId, "ID123456789");
  assert.equal(result.receiverAddress, address);
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].date, "2026-11-21 10:30");
  assert.equal(result.history[0].description, "Paket diproses");
  assert.equal(result.history[0].location, `Cikarang DC — ${address}`);
});

test("detects fresh resi that has not been picked up yet", () => {
  assert.equal(isFreshSpxEntry({ records: [{ status_raw: "SLSTN Created" }, { status_raw: "Manifested" }] }), true);
  assert.equal(isFreshSpxEntry({ records: [{ status_raw: "SLSTN Created" }] }), true);
  assert.equal(isFreshSpxEntry({ records: [{ status_raw: "SLSTN Created" }, { status_raw: "Pickup From Domestic Seller" }] }), false);
  assert.equal(isFreshSpxEntry({ records: [{ status_raw: "Out For Delivery" }] }), false);
  assert.equal(isFreshSpxEntry({ records: [] }), false);
  assert.equal(isFreshSpxEntry(null), false);
});

test("finds the resi creation checkpoint and matches its print time", () => {
  const records = [
    { status_raw: "Delivered", actual_time: "2026-11-25T03:15:00.000Z" },
    { status_raw: "Out For Delivery", actual_time: "2026-11-25T01:00:00.000Z" },
    { status_raw: "Manifested", actual_time: "2026-11-20T05:20:00.000Z" },
    { status_raw: "SLSTN Created", actual_time: "2026-11-20T05:12:00.000Z" },
  ];
  const created = findSpxCreation(records);
  assert.equal(created.dateTime.date, "2026-11-20");
  assert.equal(created.dateTime.time, "12:12");
  assert.equal(created.record.status_raw, "SLSTN Created");
  assert.equal(matchSpxCreation(records, "2026-11-20", { start: 720, end: 780 }).record.status_raw, "SLSTN Created");
  assert.equal(matchSpxCreation(records, "2026-11-20", { start: 600, end: 660 }), null);
  assert.equal(matchSpxCreation(records, "2026-11-25"), null);
  assert.equal(matchSpxCreation([], "2026-11-20"), null);
});

test("matches the print time only, never a later movement checkpoint", () => {
  const records = [
    { status_raw: "Delivered", actual_time: "2026-11-25T03:15:00.000Z" },        // 10:15 WIB
    { status_raw: "Out For Delivery", actual_time: "2026-11-25T01:00:00.000Z" }, // 08:00 WIB
    { status_raw: "Manifested", actual_time: "2026-11-20T05:20:00.000Z" },      // 12:20 WIB
    { status_raw: "SLSTN Created", actual_time: "2026-11-20T05:12:00.000Z" },   // 12:12 WIB
  ];
  // Window jam cetak → yang dipakai checkpoint cetak (paling awal).
  const printed = matchSpxCreation(records, "2026-11-20", { start: 720, end: 780 });
  assert.equal(printed.record.status_raw, "SLSTN Created");
  assert.equal(printed.dateTime.time, "12:12");

  // Resi yang HANYA bergerak di window lain tidak boleh lolos.
  assert.equal(matchSpxCreation(records, "2026-11-25", { start: 480, end: 540 }), null);
  assert.equal(matchSpxCreation(records, "2026-11-25"), null);

  // Endpoint scan memakai nama status pendek "Created" untuk checkpoint cetak.
  const scanRecords = [
    { status: "Delivered", actual_time: "2026-11-25T03:15:00.000Z" },
    { status: "Created", actual_time: "2026-11-20T05:12:00.000Z" },
  ];
  const scanHit = matchSpxCreation(scanRecords, "2026-11-20", { start: 720, end: 780 });
  assert.equal(scanHit.record.status, "Created");
  assert.equal(scanHit.dateTime.time, "12:12");
  assert.equal(matchSpxCreation(scanRecords, "2026-11-25", { start: 480, end: 540 }), null);

  // Tanpa jejak cetak sama sekali (riwayat terpotong): jangan menebak dari
  // checkpoint gerakan, tapi AWAL CETAK RESI (tampilan) tetap pakai tertua.
  const movementOnly = [
    { status: "SOC_LHUnloaded", actual_time: "2026-12-04T23:08:09.000Z" },
    { status: "SOC_LHTransporting", actual_time: "2026-12-04T04:50:09.000Z" },
  ];
  assert.equal(findSpxPrintCheckpoint(movementOnly), null);
  assert.equal(matchSpxCreation(movementOnly, "2026-12-04"), null);
  assert.equal(findSpxCreation(movementOnly).dateTime.date, "2026-12-04");
});

test("labels SPX statuses in Indonesian", () => {
  assert.equal(humanizeSpxStatus("Delivered"), "Terkirim");
  assert.equal(humanizeSpxStatus("Out For Delivery"), "Sedang Diantar");
  assert.equal(humanizeSpxStatus("Status Tak Dikenal"), "Status Tak Dikenal");
  assert.equal(humanizeSpxStatus(""), "Belum ada status");
});

test("formats the raw SPX hub address", () => {
  assert.equal(
    formatSpxAddress("ID BANTEN KAB. LEBAK CIJAKU  73V3+2H7, Kec. Cijaku, Kabupaten Lebak, Banten"),
    "Kec. Cijaku, Kabupaten Lebak, Banten",
  );
  assert.equal(
    formatSpxAddress("ID JAWA BARAT KAB. BOGOR BABAKAN MADANG Gudang bastian (PT. FARMA SEVAKA NUSANTARA), Gudang Bastian, Citaringgul, Kec. Babakan Madang, Kabupaten Bogor, Jawa Barat 16810"),
    "Citaringgul, Kec. Babakan Madang, Kabupaten Bogor, Jawa Barat 16810",
  );
  assert.equal(
    formatSpxAddress("ID KEPULAUAN RIAU KAB. KARIMUN MERAL BARAT Darussalam, Meral Bar., Kabupaten Karimun, Kepulauan Riau"),
    "Meral Bar., Kabupaten Karimun, Kepulauan Riau",
  );
  assert.equal(
    formatSpxAddress("ID JAWA TIMUR KAB. TULUNGAGUNG KAUMAN Jl. Propinsi RT.001 RW. 002, Desa Balerejo, Kecamatan Kauman, Kabupaten Tulungagung, Provinsi Jawa Timur."),
    "Desa Balerejo, Kecamatan Kauman, Kabupaten Tulungagung, Provinsi Jawa Timur.",
  );
  assert.equal(formatSpxAddress(""), "");
});

test("derives destination from delivered or in-transit records", () => {
  const banten = "ID BANTEN KAB. LEBAK CIJAKU  73V3+2H7, Kec. Cijaku, Kabupaten Lebak, Banten";
  const delivered = deriveSpxDestination([{
    tracking_name: "Delivered",
    current_location: { location_name: "Cijaku Hub", full_address: banten },
    next_location: {},
  }]);
  assert.equal(delivered.name, "Cijaku Hub");
  assert.equal(delivered.address, "Kec. Cijaku, Kabupaten Lebak, Banten");

  const transit = deriveSpxDestination([{
    tracking_name: "Domestic Line Haul Transportation",
    current_location: {
      location_name: "Sunter DC",
      full_address: "ID DKI JAKARTA KOTA JAKARTA UTARA TANJUNG PRIOK  Kawasan Pergudangan, Jakarta Utara 14340",
    },
    next_location: { location_name: "Cijaku Hub", full_address: banten },
  }]);
  assert.equal(transit.name, "Cijaku Hub");
  assert.equal(transit.address, "Kec. Cijaku, Kabupaten Lebak, Banten");

  assert.deepEqual(deriveSpxDestination([]), { name: "", address: "", area: "", raw: "" });
});

test("returns a not-found result when the live API has no matching AWB", () => {
  assert.equal(buildSpxResult("SPXID404B", new Map()).status, "Tidak ditemukan");
});

test("builds SPX AWBs from a 6-digit prefix and zero-padded serial", () => {
  assert.equal(spxAwbFromSerial("065212", 64244), "SPXID06521264244B");
  assert.equal(spxAwbFromSerial("065212", 7), "SPXID06521200007B");
});

test("parses serial range lines, including bare prefixes and comments", () => {
  assert.deepEqual(parseSpxSerialRanges("065212:64000-66000"), [
    { prefix: "065212", from: 64000, to: 66000 },
  ]);
  assert.deepEqual(parseSpxSerialRanges("063564 13000-13010"), [
    { prefix: "063564", from: 13000, to: 13010 },
  ]);
  assert.deepEqual(parseSpxSerialRanges("# catatan\n065212\n\n066178:100"), [
    { prefix: "065212", from: 0, to: 99999 },
    { prefix: "066178", from: 100, to: 100 },
  ]);
  assert.equal(countSpxSerials(parseSpxSerialRanges("065212:1-10\n066178:1-5")), 15);
});

test("rejects malformed and inverted ranges", () => {
  assert.throws(() => parseSpxSerialRanges("065212:900-100"), /terbalik/);
  assert.throws(() => parseSpxSerialRanges("bukan-angka"), /tidak valid/);
  assert.throws(() => parseSpxSerialRanges("065212:1-100000"), /tidak valid/);
  // Prefix baru yang belum ada di daftar tetap tetap diterima.
  assert.deepEqual(parseSpxSerialRanges("071234:1-2"), [{ prefix: "071234", from: 1, to: 2 }]);
});

test("iterates every AWB in a range exactly once, in order", () => {
  const awbs = [...iterateSpxAwbSerials(parseSpxSerialRanges("065212:100-102"))];
  assert.deepEqual(awbs, ["SPXID06521200100B", "SPXID06521200101B", "SPXID06521200102B"]);
});

test("builds scan jobs that cover every serial once, in order or shuffled", () => {
  const ranges = parseSpxSerialRanges("065212:100-249");
  const jobs = buildSpxScanJobs(ranges, 50);
  assert.deepEqual(jobs, [
    { prefix: "065212", from: 100, to: 149 },
    { prefix: "065212", from: 150, to: 199 },
    { prefix: "065212", from: 200, to: 249 },
  ]);
  const serials = jobs.flatMap((job) => Array.from({ length: job.to - job.from + 1 }, (_, i) => job.from + i));
  assert.equal(new Set(serials).size, 150);

  // Acak hanya mengubah urutan, bukan isi/coverage.
  const values = [0.9, 0.1, 0.7, 0.3, 0.5, 0.2, 0.8];
  let cursor = 0;
  const shuffled = buildSpxScanJobs(ranges, 50, true, () => values[cursor++ % values.length]);
  assert.deepEqual(shuffled.map((job) => job.from).sort((a, b) => a - b), [100, 150, 200]);
  assert.deepEqual(new Set(shuffled.map((job) => `${job.prefix}:${job.from}-${job.to}`)).size, 3);
});

test("matches the earliest checkpoint inside the requested WIB date and time", () => {
  // API mengembalikan terbaru → terlama.
  const records = [
    { timestamp: 1795576500, status: "Delivered", message: "diterima" }, // 2026-11-25 10:15 WIB
    { timestamp: 1795155420, status: "Created", message: "resi dibuat" }, // 2026-11-20 13:17 WIB
    { timestamp: 1795109820, status: "Created", message: "resi dibuat" }, // 2026-11-20 00:37 WIB
  ];
  const hit = matchSpxCheckpoint(records, "2026-11-20", { start: 720, end: 900 });
  assert.equal(hit.dateTime.date, "2026-11-20");
  assert.equal(hit.dateTime.time, "13:17");
  assert.equal(hit.record.status, "Created");
  assert.equal(matchSpxCheckpoint(records, "2026-11-20", { start: 0, end: 60 }).dateTime.time, "00:37");
  assert.equal(matchSpxCheckpoint(records, "2026-11-20", { start: 1000, end: 1100 }), null);
  assert.equal(matchSpxCheckpoint(records, "2026-11", null).dateTime.date, "2026-11-20");
  assert.equal(matchSpxCheckpoint([], "2026-11-20"), null);
});
