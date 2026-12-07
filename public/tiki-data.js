// ═══════════════════════════════════════════════════════════
// tiki-data.js — helper murni TIKI (bisa dites dengan node)
//
// Bentuk data dari mobile API TIKI:
//   { cnno, sys_created_on: "YYYY-MM-DD HH:mm:ss" (WIB),
//     destination_city_name, consignee_address, product, weight,
//     consignor_name, consignee_name, origin_tariff,
//     destination_tariff_code, sender_reference,
//     history: [{ entry_date, status, entry_name, entry_place, noted }] }
//
// Jam cetak resi TIKI = `sys_created_on`, yaitu saat "Shipment Data Entry"
// (MDE 01). Semua pencarian tanggal/jam mencocokkan waktu INI saja —
// checkpoint gerakan tidak pernah dianggap waktu cetak.
// ═══════════════════════════════════════════════════════════

import { TIKI_AREA } from "./tiki-area.js";

export const normalizeTikiResi = (value) => String(value ?? "").replace(/[^\d]/g, "");

// ── Kecamatan tujuan dari kode tarif ───────────────────
// TIKI hanya memberi `destination_tariff_code` (mis. TGR62.00); kecamatan
// tidak ada di respons mana pun dan tidak ada lookup balik di API TIKI.
// Tabel `TIKI_AREA` dibangun sekali oleh scripts/build-tiki-area.mjs dari
// pencarian nama di tiki.id/api/area-tariff. Kode yang dipakai beberapa
// kecamatan (mis. UPG01.00 = seluruh Kota Makassar) sengaja dibiarkan tanpa
// kecamatan — menebak kecamatan lebih buruk daripada kosong.
export function resolveTikiArea(code, table = TIKI_AREA) {
  const raw = String(code ?? "").trim().toUpperCase();
  if (!raw) return null;
  return table[raw] || null;
}

// Susun alamat tujuan: kecamatan, kota, provinsi — tanpa duplikasi
// (kota "Jakarta" tidak diulang kalau provinsinya "DKI Jakarta").
export function composeTikiAddress({ kec, kota, prov } = {}) {
  const parts = [];
  const push = (value, { skipIfInside = "" } = {}) => {
    const text = String(value ?? "").trim();
    if (!text) return;
    if (skipIfInside && skipIfInside.toLowerCase().includes(text.toLowerCase())) return;
    if (parts.some((p) => p.toLowerCase() === text.toLowerCase())) return;
    parts.push(text);
  };
  push(kec);
  push(kota, { skipIfInside: prov });
  push(prov);
  return parts.join(", ");
}

export function parseTikiAwbList(value) {
  const seen = new Map();
  for (const raw of String(value ?? "").split(/[\s,;]+/)) {
    const resi = normalizeTikiResi(raw);
    if (resi.length >= 8 && !seen.has(resi)) seen.set(resi, resi);
  }
  return [...seen.values()];
}

// `sys_created_on` sudah waktu WIB tanpa zona. Jangan dikonversi lagi
// (kalau dikonversi, jam cetak bergeser 7 jam dan hasilnya salah).
export function parseTikiDateTime(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (m) {
    return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type) => parts.find((p) => p.type === type)?.value || "";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

// Epoch milidetik untuk string WIB "YYYY-MM-DD HH:mm:ss".
export function tikiEpoch(value) {
  const raw = String(value ?? "").trim();
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/);
  if (m) return Date.parse(`${m[1]}T${m[2]}:${m[3] || "00"}+07:00`);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

// Kode status TIKI: MDE (data entry), CON, ROS, INC, DEL, POD.
export const TIKI_STATUS_LABELS = {
  MDE: "Resi Dibuat (Data Entry)",
  CON: "Diterima di Konter",
  ROS: "Diberangkatkan",
  INC: "Tiba di Cabang",
  DEL: "Sedang Diantar",
  POD: "Terkirim",
  RTS: "Dikembalikan",
  CAN: "Dibatalkan",
};

export function humanizeTikiStatus(status) {
  const raw = String(status ?? "").trim();
  if (!raw) return "Belum ada status";
  const code = raw.split(/\s+/)[0].toUpperCase();
  return TIKI_STATUS_LABELS[code] || raw;
}

// Resi "fresh" = belum bergerak: seluruh riwayat masih data entry (MDE).
export function isFreshTiki(item) {
  const history = Array.isArray(item?.history) ? item.history : [];
  if (history.length === 0) return false;
  return history.every((h) => /^MDE/i.test(String(h?.status || "").trim()));
}

export function matchTikiPrint(item, targetDate, timeRange = null, toleranceMinutes = 0) {
  const created = parseTikiDateTime(item?.sys_created_on);
  if (!created) return null;
  if (targetDate && !created.date.startsWith(targetDate)) return null;
  if (timeRange) {
    const [hour, minute] = created.time.split(":").map(Number);
    const minutes = hour * 60 + minute;
    if (minutes + toleranceMinutes < timeRange.start) return null;
    if (minutes - toleranceMinutes > timeRange.end) return null;
  }
  return created;
}

// Ubah satu entri TIKI → bentuk kartu hasil yang dipakai UI/ekspor.
// `area` opsional (untuk tes); default-nya hasil resolve kode tarif tujuan.
export function buildTikiResult(item, area = undefined) {
  const created = parseTikiDateTime(item?.sys_created_on);
  const history = Array.isArray(item?.history) ? [...item.history] : [];
  history.sort((a, b) => (tikiEpoch(b?.entry_date) || 0) - (tikiEpoch(a?.entry_date) || 0));
  const latest = history[0] || null;
  const latestDate = parseTikiDateTime(latest?.entry_date);

  const destination = String(item?.destination_city_name || "").trim();
  const address = String(item?.consignee_address || "").trim();

  const resolved = area === undefined ? resolveTikiArea(item?.destination_tariff_code) : area;
  const kecamatan = String(resolved?.kec || "").trim();
  const kota = String(resolved?.kota || "").trim();
  const provinsi = String(resolved?.prov || "").trim() || destination;
  const areaText = composeTikiAddress({ kec: kecamatan, kota, prov: provinsi });
  // TUJUAN = kota/kecamatan kalau bisa dipetakan, kalau tidak provinsi dari TIKI.
  const destinationName = kota && !provinsi.toLowerCase().includes(kota.toLowerCase()) ? kota : provinsi;

  return {
    awb: String(item?.cnno || ""),
    status: latest ? humanizeTikiStatus(latest.status) : "Belum ada status",
    statusRaw: String(latest?.status || ""),
    trackingNote: String(latest?.noted || latest?.status || "-"),
    createdDate: created?.date || "-",
    createdTime: created?.time || "-",
    createdStatus: String(history.find((h) => tikiEpoch(h?.entry_date) === tikiEpoch(item?.sys_created_on))?.status || "MDE 01"),
    destination: destinationName || "-",
    destinationAddress: areaText || address || "-",
    destinationArea: areaText || [destination, address].filter(Boolean).join(", "),
    destinationKecamatan: kecamatan,
    destinationProvince: provinsi,
    orderId: String(item?.sender_reference || ""),
    tanggal: created?.date || "-",
    jam: created?.time || "-",
    lastUpdate: latestDate ? `${latestDate.date} ${latestDate.time}` : "-",
    courier: "TIKI",
    sender: String(item?.consignor_name || "-"),
    senderAddress: String(item?.consignor_address || "-"),
    receiver: String(item?.consignee_name || "-"),
    receiverAddress: address || "-",
    product: String(item?.product || ""),
    weight: item?.weight ?? "",
    origin: String(item?.origin_tariff || ""),
    destinationCode: String(item?.destination_tariff_code || ""),
    history: history.map((h) => {
      const dt = parseTikiDateTime(h?.entry_date);
      return {
        date: dt ? `${dt.date} ${dt.time}` : String(h?.entry_date || ""),
        description: String(h?.noted || humanizeTikiStatus(h?.status) || ""),
        status: String(h?.status || ""),
        location: [h?.entry_name, h?.entry_place].filter(Boolean).join(" — "),
      };
    }),
  };
}

// Kumpulan teks yang boleh dipakai untuk mencocokkan KOTA TUJUAN.
// HANYA data TUJUAN. Tempat checkpoint (entry_name/entry_place) sengaja tidak
// ikut: paket yang hanya transit di Bandung bukan berarti tujuannya Bandung —
// aturan yang sama dengan "gerakan bukan waktu cetak".
export function tikiAreaText(item) {
  // Kecamatan/kota hasil resolve kode tarif ikut dicocokkan, supaya user bisa
  // memfilter dengan kecamatan (mis. "Pagedangan") yang tampil di kartu —
  // payload TIKI mentah hanya berisi provinsi.
  const area = resolveTikiArea(item?.destination_tariff_code);
  return [
    item?.destination_city_name,
    item?.consignee_address,
    item?.destination_tariff_code,
    area?.kec,
    area?.kota,
    area?.prov,
  ]
    .filter(Boolean)
    .join(" ");
}
