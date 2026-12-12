import test from "node:test";
import assert from "node:assert/strict";

import {
  buildTikiResult,
  composeTikiAddress,
  humanizeTikiStatus,
  isFreshTiki,
  matchTikiPrint,
  normalizeTikiResi,
  parseTikiAwbList,
  parseTikiDateTime,
  resolveTikiArea,
  tikiAreaText,
  tikiEpoch,
} from "./public/tiki-data.js";
import { tikiWindow } from "./api/_tiki.js";
import { parseTimeRange } from "./public/helpers.js";

// Fixture nyata dari mobile API TIKI (resi 660021312345).
const SAMPLE = {
  cnno: "660021312345",
  sender_reference: "",
  origin_tariff: "BGR01.00",
  destination_tariff_code: "CGK01.00",
  destination_city_name: "DKI Jakarta",
  product: "REG",
  sys_created_on: "2021-02-02 17:19:54",
  consignor_name: "MARIETHA",
  consignor_address: "Jawa Barat",
  consignee_name: "LEONARD",
  consignee_address: "DKI Jakarta",
  weight: 1,
  history: [
    { entry_date: "2021-02-03 10:43:10", status: "POD 01", entry_name: "PANJANG [JAKARTA]", entry_place: "JAKARTA", noted: "Success / [M] RECEIVED BY : RISA" },
    { entry_date: "2021-02-03 07:13:38", status: "DEL 01", entry_name: "PANJANG [JAKARTA]", entry_place: "JAKARTA", noted: "With Delivery Courier" },
    { entry_date: "2021-02-02 17:19:54", status: "MDE 01", entry_name: "CILEBUT [BOGOR]", entry_place: "BOGOR", noted: "Shipment Data Entry at BOGOR" },
  ],
};

test("normalizeTikiResi hanya menyisakan angka", () => {
  assert.equal(normalizeTikiResi(" 6600-2131-2345 "), "660021312345");
  assert.equal(normalizeTikiResi("abc"), "");
});

test("parseTikiAwbList unik dan urut", () => {
  assert.deepEqual(
    parseTikiAwbList("660021312345\n660021312346, 660021312345"),
    ["660021312345", "660021312346"],
  );
});

test("jam cetak TIKI dibaca apa adanya (WIB, tidak digeser 7 jam)", () => {
  assert.deepEqual(parseTikiDateTime("2021-02-02 17:19:54"), { date: "2021-02-02", time: "17:19" });
  assert.equal(tikiEpoch("2021-02-02 17:19:54"), Date.parse("2021-02-02T17:19:54+07:00"));
});

test("buildTikiResult memetakan field penting ke bentuk kartu", () => {
  const result = buildTikiResult(SAMPLE);
  assert.equal(result.awb, "660021312345");
  assert.equal(result.createdDate, "2021-02-02");
  assert.equal(result.createdTime, "17:19");
  assert.equal(result.destination, "DKI Jakarta");
  assert.equal(result.destinationAddress, "DKI Jakarta");
  assert.equal(result.status, "Terkirim");
  assert.equal(result.trackingNote, "Success / [M] RECEIVED BY : RISA");
  assert.equal(result.lastUpdate, "2021-02-03 10:43");
  assert.equal(result.courier, "TIKI");
  assert.equal(result.receiver, "LEONARD");
  // riwayat terbaru dulu
  assert.equal(result.history[0].date, "2021-02-03 10:43");
  assert.equal(result.history.at(-1).date, "2021-02-02 17:19");
});

test("buildTikiResult menampilkan kecamatan tujuan dari kode tarif", () => {
  const item = { ...SAMPLE, destination_tariff_code: "TGR62.00" };
  const result = buildTikiResult(item, { kec: "Pagedangan", kota: "Tangerang", prov: "Banten" });
  assert.equal(result.destinationKecamatan, "Pagedangan");
  assert.equal(result.destinationAddress, "Pagedangan, Tangerang, Banten");
  assert.equal(result.destination, "Tangerang");
  // nama penerima ikut ke kartu (dipakai baris NAMA PENERIMA)
  assert.equal(result.receiver, "LEONARD");
});

test("resolveTikiArea memakai tabel yang diberikan dan null kalau kode kosong", () => {
  const table = { "TGR62.00": { kec: "Pagedangan", kota: "Tangerang", prov: "Banten" } };
  assert.equal(resolveTikiArea(" tgr62.00 ", table).kec, "Pagedangan");
  assert.equal(resolveTikiArea("XXX99.00", table), null);
  assert.equal(resolveTikiArea("", table), null);
});

test("composeTikiAddress tidak mengulang kota yang sudah ada di provinsi", () => {
  assert.equal(composeTikiAddress({ kec: "", kota: "Jakarta", prov: "DKI Jakarta" }), "DKI Jakarta");
  assert.equal(composeTikiAddress({ kec: "Pagedangan", kota: "Tangerang", prov: "Banten" }), "Pagedangan, Tangerang, Banten");
  assert.equal(composeTikiAddress({ kec: "", kota: "Makassar", prov: "Sulawesi Selatan" }), "Makassar, Sulawesi Selatan");
  assert.equal(composeTikiAddress({}), "");
});

test("tikiAreaText memuat kecamatan hasil kode tarif supaya filter bisa pakai kecamatan", () => {
  const item = { destination_city_name: "Banten", consignee_address: "Banten", destination_tariff_code: "TGR62.00" };
  const text = tikiAreaText(item);
  assert.match(text, /Pagedangan/);
  assert.match(text, /Tangerang/);
  assert.match(text, /Banten/);
  // kode yang tidak dikenal tetap jatuh ke data mentah TIKI
  assert.equal(tikiAreaText({ destination_city_name: "DKI Jakarta" }).includes("Jakarta"), true);
});

test("isFreshTiki hanya true kalau seluruh riwayat data entry (MDE)", () => {
  assert.equal(isFreshTiki({ history: [{ status: "MDE 01" }] }), true);
  assert.equal(isFreshTiki(SAMPLE), false);
  assert.equal(isFreshTiki({ history: [] }), false);
});

test("matchTikiPrint memakai sys_created_on + toleransi yang diberikan", () => {
  const item = { ...SAMPLE, sys_created_on: "2026-11-20 11:55:30" };
  assert.ok(matchTikiPrint(item, "2026-11-20", { start: 12 * 60, end: 15 * 60 }, 5));
  assert.equal(matchTikiPrint(item, "2026-11-20", { start: 12 * 60, end: 15 * 60 }, 4), null);
  assert.equal(matchTikiPrint(item, "2026-11-19", null, 5), null);
});

test("humanizeTikiStatus menerjemahkan kode status", () => {
  assert.equal(humanizeTikiStatus("MDE 01"), "Resi Dibuat (Data Entry)");
  assert.equal(humanizeTikiStatus("POD 01"), "Terkirim");
  assert.equal(humanizeTikiStatus("XYZ 99"), "XYZ 99");
});

test("tikiWindow: jam 12:00-15:00 → 11:58-15:02 WIB", () => {
  const window = tikiWindow("2026-11-20", { start: 12 * 60, end: 15 * 60 });
  assert.equal(window.start, Date.parse("2026-11-20T11:58:00+07:00"));
  assert.equal(window.end, Date.parse("2026-11-20T15:02:59+07:00"));
});

test("tikiWindow: hari ini tanpa jam tidak menyeberang ke hari sebelumnya", () => {
  const window = tikiWindow("2026-11-20", null);
  assert.equal(window.start, Date.parse("2026-11-20T00:00:00+07:00"));
  assert.equal(window.end, Date.parse("2026-11-20T23:59:59+07:00"));
});

test("tikiWindow: bulan penuh & tanggal tidak valid", () => {
  const window = tikiWindow("2026-11", null);
  assert.equal(window.start, Date.parse("2026-11-01T00:00:00+07:00"));
  assert.equal(window.end, Date.parse("2026-11-30T23:59:59+07:00"));
  assert.equal(tikiWindow("2026-13", null), null);
  assert.equal(tikiWindow("20-11-20", null), null);
});

test("parseTimeRange menerima rentang sepanjang hari 00:00-23:59", () => {
  // `00:00` = 0 menit itu falsy; cek truthy dulu pernah menolak rentang ini.
  assert.deepEqual(parseTimeRange("00:00-23:59"), { start: 0, end: 1439 });
  assert.deepEqual(parseTimeRange("00:00"), { start: 0, end: 0 });
  assert.deepEqual(parseTimeRange("13:00-11:00"), { start: 660, end: 780 });
  assert.equal(parseTimeRange(""), null);
  assert.equal(parseTimeRange("24:00-01:00"), null);
});
