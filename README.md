# AWB Tracker · SPX

Web app SPX Express (Vercel-ready). Semua mode SiCepat sudah dilepas — UI, alur kerja, dan endpoint khusus SPX. Tidak butuh kode akses atau login.

## Jalankan lokal

```bash
npm ci
npm run build
node preview-server.js
```

Buka `http://localhost:8001` (bisa diganti dengan `PORT=8002`). `preview-server.js` melayani `public/` sekaligus `/api/spx-track` dan `/api/spx-scan`, jadi cocok untuk uji tanpa `vercel dev`.

## Cara pakai

Ada dua alur, sama seperti web SiCepat sebelumnya:

1. **Lacak per resi** — isi **NOMOR RESI** (satu per baris) lalu klik **Lacak Resi**.
   Contoh: `SPXID06521264244B`.
2. **Cari berdasarkan tanggal/jam/tujuan** — kosongkan NOMOR RESI, isi **TANGGAL/BULAN** (`YYYY-MM-DD` atau `YYYY-MM`), **JAM** (`HH:mm` atau `HH:mm-HH:mm`), **KOTA/KECAMATAN TUJUAN** (opsional), dan **RENTANG NOMOR SPX**, lalu klik **🔍 Lacak**.

3. **Cari acak (cepat dapat contoh)** — isi TANGGAL dan (opsional) JAM/KOTA, atur **TARGET HASIL ACAK** (1-50), lalu klik **🎲 Cari Acak**. Nomor dipilih acak dari rentang/prefix; kalau rentang dan resi kosong, dipilih acak dari semua prefix dikenal. Scan berhenti begitu jumlah hasil tercapai, jadi tidak perlu menunggu seluruh rentang selesai. Cocok untuk "cari contoh paket yang bergerak jam sekian, tampilkan alamat tujuannya".

```
065212:64000-66000
063564
```

Satu baris satu rentang; prefix tanpa rentang berarti `00000-99999`. Kalau kolom rentang kosong, dipakai resi di **NOMOR RESI** sebagai jangkar: aplikasi memindai ±1.000 nomor di sekitar resi itu (blok cetakan terbaru), bukan seluruh 100.000. Prefix apa pun yang 6 digit diterima, jadi prefix baru tidak perlu didaftarkan dulu. Timestamp dibandingkan dalam WIB dengan toleransi ±5 menit.

Toggle **HANYA RESI FRESH (BELUM DIJEMPUT)** menyaring hasil: hanya resi yang seluruh checkpoint-nya masih sebatas pembuatan/manifest (`SLSTN Created`, `Manifested`) — belum ada pickup, sortir, atau linehaul. Cocok untuk mencari resi baru yang belum diserahkan ke kurir; kalau dinyalakan untuk tanggal lama, hasilnya biasanya kosong karena paketnya sudah bergerak.

Selama scan/pencarian berjalan ada tombol **⏸ Pause** (berubah jadi **▶ Lanjut**) dan **⏹ Stop**. Jeda menghentikan pengambilan potongan berikutnya tanpa menghapus hasil yang sudah muncul; Stop juga tidak mengosongkan layar — hasil terakhir tetap ditampilkan supaya bisa dibaca atau diekspor. Tombol **↻ Reset** tetap menghapus semuanya.

Catatan hasil:

- **AWAL CETAK RESI** = checkpoint paling awal (`SLSTN Created` / `Manifested`), yaitu saat nomor resi dibuat/dicetak.
- Pencarian tanggal/jam mencocokkan **jam cetak resi** lebih dulu (`SLSTN Created` / `Manifested`), lalu **checkpoint lain** sebagai fallback. Artinya resi yang dicetak pada jam tersebut tetap ketemu walau sekarang sudah bergerak/terkirim, dan paket yang bergerak pada jam tersebut juga tetap ketemu walau dicetak lebih awal. Kalau yang cocok adalah checkpoint selain jam cetak, kartu menampilkan **TGL. COCOK / JAM COCOK / STATUS SAAT COCOK** di bawah AWAL CETAK RESI.
- Kalau ada resi tanpa jejak cetak, dipakai checkpoint paling awal sebagai gantinya (ditandai sebagai AWAL CETAK).
- **TUJUAN** = nama hub terakhir/terdekat (mis. `Cijaku Hub`), **ALAMAT TUJUAN** = kecamatan/kabupaten/provinsi hub tersebut.
- **STATUS TERKINI** dan **UPDATE TERAKHIR** adalah data terakhir paket (informasi tambahan, bukan dasar pencocokan).
- Tombol **detail (n)** membuka seluruh riwayat checkpoint beserta hub + alamat tiap checkpoint.
- SPX tidak mengirim nama/alamat penerima maupun pengirim, jadi kolom itu tidak ditampilkan. Nomor pesanan Shopee (`sls_tn`) ikut ditampilkan bila ada.

## Endpoint

| Endpoint | Sumber SPX | Kegunaan |
|---|---|---|
| `/api/spx-track?awb=...` | `spx.co.id/shipment/order/open/order/get_order_info?spx_tn=...` | Detail satu resi: status Indonesia, riwayat checkpoint, hub + alamat tujuan, nomor pesanan. `retcode 2` → HTTP 404. |
| `/api/spx-scan?prefix=&from=&to=&date=&time=` | `spx.co.id/api/v2/fleet_order/tracking/search` (signature SHA-256) | Scan rentang serial untuk mencocokkan tanggal/jam. Maks 800 nomor per panggilan; klien memecah rentang dan melanjutkan dari `nextFrom`. |

Scan memakai endpoint ringan untuk menyaring tanggal/jam, lalu hanya kandidat yang cocok diambil detailnya lewat `/api/spx-track` — supaya pemindaian ribuan nomor tetap cepat dan hemat bandwidth.

## Deploy Vercel

Import repo ini sebagai project baru: build command `npm run build`, output directory `public`. Endpoint SPX publik tidak butuh API key. Variabel di `.env.example` hanya diperlukan untuk fitur lama (music/R2); fitur SPX tidak memakainya.

## Tes

```bash
node --test spx-data.test.js
```
