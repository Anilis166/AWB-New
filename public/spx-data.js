export const normalizeResi = (value) => String(value ?? "").trim().toUpperCase();

export function parseSpxAwbList(value) {
  const awbs = new Map();
  for (const rawAwb of String(value ?? "").split(/[\s,;]+/)) {
    const resi = normalizeResi(rawAwb);
    if (resi && !awbs.has(resi)) awbs.set(resi, resi);
  }
  return [...awbs.values()];
}

export function formatSpxAwb(value) {
  const resi = normalizeResi(value);
  if (!resi) return "";
  // If already in SPXID format, ensure it ends with "B"
  if (resi.startsWith("SPXID")) {
    // Remove existing B suffix then add it back to normalize
    return resi.replace(/B$/, "") + "B";
  }
  // Add SPXID prefix and ensure B suffix
  return `SPXID${resi.replace(/B$/, "")}B`;
}

// ── Waktu WIB (Asia/Jakarta) ─────────────────────────────
export function formatSpxDateTime(value) {
  if (!value) return null;
  const raw = typeof value === "number" ? new Date(value * 1000) : String(value);
  const date = raw instanceof Date
    ? raw
    : new Date(
        !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) && /^\d{4}-\d{2}-\d{2}[T ]/.test(raw)
          ? `${raw.replace(" ", "T")}+07:00`
          : raw,
      );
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
  const part = (type) => parts.find((value) => value.type === type)?.value || "";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

function checkpointLocation(record) {
  const location = record.location ?? record.current_location ?? record.next_location;
  if (typeof location === "string") return location;
  return location?.location_name || location?.name || "";
}

// ── Label status SPX → Bahasa Indonesia ──────────────────
export const SPX_STATUS_LABELS = {
  "SLSTN Created": "Resi Dibuat",
  Manifested: "Manifest",
  "Dropoff Done By Domestic Seller": "Diserahkan Penjual",
  "Pickup From Domestic Seller": "Dijemput dari Penjual",
  "Enter Domestic First Mile Hub": "Masuk Hub Asal",
  "Packed in First Mile Hub": "Dikemas di Hub Asal",
  "Left Domestic First Mile Hub": "Keluar Hub Asal",
  "Enter Domestic Sorting Center": "Masuk Pusat Sortir",
  "Packed in Domestic Sorting Centre": "Disortir",
  "Domestic Line Haul Transportation": "Dalam Perjalanan",
  "Domestic Line Haul End": "Tiba di Lokasi Transit",
  "Enter Last Mile Hub": "Masuk Hub Tujuan",
  "Delivery Driver Assigned": "Kurir Ditugaskan",
  "Out For Delivery": "Sedang Diantar",
  Delivered: "Terkirim",
};

export function humanizeSpxStatus(status) {
  const raw = String(status ?? "").trim();
  if (!raw) return "Belum ada status";
  return SPX_STATUS_LABELS[raw] || raw;
}

// Status yang menandakan resi baru dibuat dan belum disentuh kurir.
export const SPX_PRE_PICKUP_STATUSES = ["SLSTN Created", "Manifested"];

// Titik "awal cetak": checkpoint paling awal (SLSTN Created / Manifested).
// Dipakai untuk mencocokkan jam cetak resi sesuai kolom TANGGAL/JAM.
export function findSpxCreation(records) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) return null;
  let best = null;
  for (const record of list) {
    const raw = String(record.status_raw || record.status || record.tracking_name || "").trim();
    if (!SPX_PRE_PICKUP_STATUSES.includes(raw)) continue;
    const dateTime = formatSpxDateTime(record.actual_time ?? record.timestamp);
    if (!dateTime) continue;
    if (!best || `${dateTime.date} ${dateTime.time}` < `${best.dateTime.date} ${best.dateTime.time}`) {
      best = { record, dateTime };
    }
  }
  if (best) return best;
  const oldest = list[list.length - 1];
  const dateTime = formatSpxDateTime(oldest.actual_time ?? oldest.timestamp);
  return dateTime ? { record: oldest, dateTime } : null;
}

export function matchSpxCreation(records, targetDate, timeRange = null, toleranceMinutes = 0) {
  const created = findSpxCreation(records);
  if (!created) return null;
  const { date, time } = created.dateTime;
  if (!date.startsWith(targetDate)) return null;
  if (timeRange) {
    const [hour, minute] = time.split(":").map(Number);
    const minutes = hour * 60 + minute;
    if (minutes + toleranceMinutes < timeRange.start) return null;
    if (minutes - toleranceMinutes > timeRange.end) return null;
  }
  return created;
}

// Pencocokan "gabungan": utamakan jam cetak resi (SLSTN Created/Manifested)
// supaya hasil tetap sesuai kolom TANGGAL/JAM dan AWAL CETAK RESI. Kalau jam
// cetak tidak masuk window, checkpoint lain yang cocok dipakai sebagai
// fallback — paket yang sudah bergerak tetap ketemu (seperti sebelum fix),
// dan kartu menampilkan TGL/JAM COCOK saat checkpoint itu bukan jam cetak.
export function matchSpxCreationOrCheckpoint(records, targetDate, timeRange = null, toleranceMinutes = 0) {
  return matchSpxCreation(records, targetDate, timeRange, toleranceMinutes)
    || matchSpxCheckpoint(records, targetDate, timeRange, toleranceMinutes);
}

// Resi "fresh": seluruh checkpoint masih sebatas pembuatan/manifest,
// belum ada pickup/dropoff/sortir/linehaul.
export function isFreshSpxEntry(entry) {
  const records = Array.isArray(entry?.records) ? entry.records : [];
  if (records.length === 0) return false;
  return records.every((record) => {
    const raw = String(record.status_raw || record.status || record.tracking_name || "").trim();
    return SPX_PRE_PICKUP_STATUSES.includes(raw);
  });
}

// Alamat SPX mentah: "ID BANTEN KAB. LEBAK CIJAKU  73V3+2H7, Kec. Cijaku, Kabupaten Lebak, Banten"
// → "Kec. Cijaku, Kabupaten Lebak, Banten"
export function formatSpxAddress(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const clean = raw.replace(/^ID\s+/i, "").replace(/\s+/g, " ");
  const parts = clean.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return "";

  // Mulai dari bagian administratif pertama (Kec./Kel./Desa/Kab./Kota),
  // supaya deretan kode pos/plus-code di depan tidak ikut tampil.
  const startIndex = parts.findIndex((part) =>
    /^(kec\.?|kecamatan|kel\.?|kelurahan|desa|kab\.?|kabupaten|kota)(\s|$)/i.test(part),
  );
  if (startIndex > 0) {
    // Ikutkan satu bagian sebelumnya kalau itu nama kelurahan/daerah
    // (pendek, tanpa angka, bukan deretan KAB./KOTA).
    const previous = parts[startIndex - 1];
    const keepPrevious = previous
      && previous.length <= 25
      && !/\d/.test(previous)
      && !/(kab\.?|kota|kec\.?|kel\.?)/i.test(previous);
    return parts.slice(keepPrevious ? startIndex - 1 : startIndex).join(", ");
  }

  // Tidak ada penanda administratif: buang bagian pertama kalau isinya
  // hanya kapital + plus code.
  const first = parts[0];
  const letters = first.replace(/[^A-Za-z]/g, "");
  if (parts.length > 1 && (!letters || letters === letters.toUpperCase())) {
    return parts.slice(1).join(", ");
  }
  return parts.join(", ");
}

// Tujuan = hub terakhir yang diketahui. Kalau paket sudah antar/terkirim pakai
// lokasi checkpoint terbaru; kalau masih transit pakai next_location.
export function deriveSpxDestination(records) {
  const list = Array.isArray(records) ? records : [];
  const first = list[0] || {};
  const latestName = String(first.tracking_name || first.status || "");
  const finalLeg = /delivered|out for delivery|delivery driver/i.test(latestName);
  let location = finalLeg ? first.current_location : null;

  if (!location) {
    for (const record of list) {
      for (const candidate of [record.next_location, record.current_location]) {
        if (candidate && (candidate.location_name || candidate.full_address)) {
          location = candidate;
          break;
        }
      }
      if (location) break;
    }
  }
  location = location || {};
  const name = String(location.location_name || location.name || "").trim();
  const address = formatSpxAddress(location.full_address || location.address || "");
  return {
    name,
    address,
    area: [name, address].filter(Boolean).join(", "),
    raw: String(location.full_address || "").trim(),
  };
}

export function buildSpxResult(awb, tracking) {
  const resi = normalizeResi(awb);
  const entry = tracking.get(resi);
  const latestDate = entry?.latest_checkpoint_date ?? "";
  const latestDateTime = formatSpxDateTime(latestDate);
  const destination = entry?.destination || { name: "", address: "", area: "", raw: "" };
  const created = findSpxCreation(entry?.records);

  return {
    awb: entry?.waybill_id ?? awb,
    status: entry ? humanizeSpxStatus(entry.latest_status) : "Tidak ditemukan",
    statusRaw: entry?.latest_status || "",
    receiver: "-",
    trackingNote: entry?.latest_note || "-",
    createdDate: created?.dateTime.date ?? "-",
    createdTime: created?.dateTime.time ?? "-",
    createdStatus: created?.record?.status ?? "",
    destination: destination.name || "-",
    destinationAddress: destination.address || "-",
    destinationArea: destination.area || "",
    orderId: entry?.sls_tn || "",
    lastUpdate: latestDateTime ? `${latestDateTime.date} ${latestDateTime.time}` : latestDate || "-",
    jam: latestDateTime?.time ?? "-",
    tanggal: latestDateTime?.date ?? "-",
    courier: "SPX",
    sender: "-",
    senderAddress: "-",
    receiverAddress: destination.address || "-",
    history: entry?.records?.map((record) => {
      const dateTime = formatSpxDateTime(record.actual_time ?? record.timestamp);
      const locationName = record.location_name || checkpointLocation(record);
      const locationAddress = record.location_address
        || formatSpxAddress(
          record.location?.full_address || record.current_location?.full_address || "",
        );
      return {
        date: dateTime ? `${dateTime.date} ${dateTime.time}` : String(record.actual_time ?? ""),
        description: String(
          record.description || record.message || record.status_raw || record.status || record.tracking_name || "",
        ),
        location: [locationName, locationAddress].filter(Boolean).join(" — "),
      };
    }) ?? [],
  };
}

// ═══════════════════════════════════════════════════════
// SCAN SPX BERDASARKAN NOMOR (prefix + serial 5 digit)
// Meniru AWB Tool (SPX) By RB: tidak ada endpoint daftar AWB,
// jadi nomor resi dipindai satu per satu lalu checkpoint-nya
// dicocokkan dengan tanggal/jam target.
// ═══════════════════════════════════════════════════════

// Prefix 6 digit SPX yang pernah terlihat pada data nyata.
export const SPX_PREFIXES = ["061609", "063564", "065212", "066178", "068265"];

const SERIAL_MIN = 0;
const SERIAL_MAX = 99999;

export function spxAwbFromSerial(prefix, serial) {
  return `SPXID${prefix}${String(serial).padStart(5, "0")}B`;
}

// Terima satu atau beberapa baris:
//   065212                  → serial 00000-99999
//   065212:64000-66000      → serial 64000-66000
//   065212 64000-66000
// Baris kosong / diawali # diabaikan.
export function parseSpxSerialRanges(value) {
  const ranges = [];
  for (const rawLine of String(value ?? "").split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const match = line.match(/^(\d{6})\s*(?:[:=]\s*|\s+)?(\d{1,5})?\s*(?:-{1,2}\s*(\d{1,5}))?$/);
    if (!match) {
      throw new Error(`Baris "${line}" tidak valid. Contoh: 065212:64000-66000`);
    }
    const prefix = match[1];
    // Prefix tidak lagi dibatasi daftar tetap: SPX memakai prefix baru dari
    // waktu ke waktu, dan resi baru tidak akan ketemu kalau prefix ditolak.
    const from = match[2] ? Number(match[2]) : SERIAL_MIN;
    const to = match[3] ? Number(match[3]) : match[2] ? Number(match[2]) : SERIAL_MAX;
    if (from > to) throw new Error(`Rentang ${line} terbalik (awal > akhir).`);
    if (to > SERIAL_MAX) throw new Error(`Serial ${to} melebihi ${SERIAL_MAX}.`);
    ranges.push({ prefix, from, to });
  }
  return ranges;
}

export function countSpxSerials(ranges) {
  return ranges.reduce((total, { from, to }) => total + (to - from + 1), 0);
}

// Pecah rentang jadi potongan (chunk) yang dikirim ke /api/spx-scan.
// randomize=true → urutan chunk diacak supaya hasil pertama cepat keluar
// tanpa harus menyisir serial dari awal.
export function buildSpxScanJobs(ranges, chunkSize = 500, randomize = false, random = Math.random) {
  const size = Math.max(1, Math.floor(chunkSize));
  const jobs = [];
  for (const { prefix, from, to } of ranges) {
    for (let start = from; start <= to; start += size) {
      jobs.push({ prefix, from: start, to: Math.min(start + size - 1, to) });
    }
  }
  if (randomize) {
    for (let i = jobs.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = jobs[i];
      jobs[i] = jobs[j];
      jobs[j] = swap;
    }
  }
  return jobs;
}

export function* iterateSpxAwbSerials(ranges) {
  for (const { prefix, from, to } of ranges) {
    for (let serial = from; serial <= to; serial++) {
      yield spxAwbFromSerial(prefix, serial);
    }
  }
}

// Cari checkpoint yang cocok dengan tanggal (YYYY-MM-DD / YYYY-MM) dan jam.
// records dari API SPX berurutan terbaru → terlama, jadi iterasi dibalik
// supaya checkpoint paling awal yang cocok yang dipakai.
export function matchSpxCheckpoint(records, targetDate, timeRange = null, toleranceMinutes = 0) {
  if (!Array.isArray(records) || !records.length) return null;
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index];
    const dateTime = formatSpxDateTime(record.actual_time ?? record.timestamp);
    if (!dateTime) continue;
    if (!dateTime.date.startsWith(targetDate)) continue;
    if (timeRange) {
      const [hour, minute] = dateTime.time.split(":").map(Number);
      const minutes = hour * 60 + minute;
      if (minutes + toleranceMinutes < timeRange.start) continue;
      if (minutes - toleranceMinutes > timeRange.end) continue;
    }
    return { record, dateTime };
  }
  return null;
}

