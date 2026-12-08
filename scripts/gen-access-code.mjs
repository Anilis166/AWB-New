// scripts/gen-access-code.mjs — bikin kode akses baru untuk Google Sheet lisensi.
//
// Pakai: node scripts/gen-access-code.mjs [jumlah]
// Hasil: kode format AWB-XXXX-XXXX-XXXX-XXXX, tanpa huruf/angka mirip
//        (0/O, 1/I/L) supaya tidak salah ketik saat dikirim ke pembeli.
const COUNT = Math.max(1, Number(process.argv[2]) || 1);
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // tanpa 0 1 I L O

function block(len = 4) {
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

for (let i = 0; i < COUNT; i++) {
  console.log(`AWB-${block()}-${block()}-${block()}-${block()}`);
}
