# Catatan Pengeluaran Keluarga

Bot WhatsApp monolith untuk mencatat pengeluaran keluarga dari chat pribadi, mengategorikannya secara deterministik, menyimpannya ke SQLite, dan membuat rekap harian/bulanan. Tidak ada AI API, dashboard, atau layanan eksternal.

> Baileys adalah library tidak resmi dan tidak berafiliasi dengan WhatsApp. Gunakan nomor khusus bot, hanya untuk keluarga, dan hindari pengiriman massal.

## Arsitektur

Satu proses Node.js menjalankan koneksi WhatsApp Baileys, parser dan command handler, SQLite lokal (WAL), serta server HTTP bawaan untuk `GET /health`. Folder `data` dan `auth` dipasang sebagai volume persisten.

## Persyaratan

- Docker Engine 24+ dan Docker Compose v2 (disarankan), atau Node.js 24 LTS untuk lokal.
- Server dengan akses internet ke WhatsApp dan waktu sistem yang benar.
- Nomor WhatsApp khusus yang dapat membuka menu **Perangkat tertaut**.

## Konfigurasi

```bash
cp .env.example .env
```

Pada PowerShell: `Copy-Item .env.example .env`.

Wajib isi nomor keluarga:

```env
ALLOWED_NUMBERS=6281234567890,6289876543210
FAMILY_NAMES=6281234567890:Ayah,6289876543210:Ibu
```

Nomor `08...`, `628...`, dan `+628...` dinormalisasi menjadi `628...`. Aplikasi berhenti jika `ALLOWED_NUMBERS` kosong atau tidak valid. Untuk Docker, biarkan `DB_PATH=/app/data/expenses.db` dan `AUTH_DIR=/app/auth`.

### Mode pairing QR

Isi `.env`:

```env
PAIRING_MODE=qr
PAIRING_PHONE_NUMBER=
```

Jalankan:

```bash
docker compose up -d --build
docker compose logs -f expense-bot
```

Di ponsel buka WhatsApp → **Perangkat tertaut / Linked Devices** → **Tautkan perangkat**, lalu pindai QR dari log. QR akan diperbarui ketika kedaluwarsa. Mode ini tidak pernah meminta pairing code.

### Mode pairing code

Isi `.env` dengan nomor akun WhatsApp yang akan ditautkan:

```env
PAIRING_MODE=code
PAIRING_PHONE_NUMBER=6281234567890
```

Nomor dinormalisasi menjadi format internasional tanpa `+`. Jalankan:

```bash
docker compose up -d --build
docker compose logs -f expense-bot
```

Cari baris `PAIRING CODE WHATSAPP: ...` di log. Pada WhatsApp pilih **Perangkat tertaut** → **Tautkan perangkat** → **Tautkan dengan nomor telepon**, lalu masukkan code tersebut. Satu socket hanya meminta satu code dan mode ini tidak mencetak QR.

Setelah pairing selesai, credential disimpan di `./auth`; restart container tidak meminta pairing ulang selama session masih valid.

## Health check

```bash
curl http://127.0.0.1:3000/health
```

Health mengembalikan HTTP 200 hanya ketika WhatsApp terhubung dan SQLite sehat. Selama menunggu pairing atau reconnect, respons HTTP 503 dengan status `degraded` adalah normal.

## Menjalankan dan menguji secara lokal

Untuk lokal, ubah `DB_PATH=./data/expenses.db` dan `AUTH_DIR=./auth` di `.env`, lalu:

```bash
npm install
npm test
npm run lint
npm start
```

## Reset auth secara manual

Aplikasi tidak pernah menghapus auth state otomatis. Reset hanya diperlukan jika session logout/rusak, pairing sebelumnya tidak selesai, atau Anda sengaja ingin menautkan ulang.

Untuk instalasi Docker:

```bash
docker compose stop expense-bot
docker compose run --rm expense-bot npm run auth:reset
# ketik: RESET AUTH
docker compose up -d expense-bot
docker compose logs -f expense-bot
```

Untuk instalasi Node lokal:

```bash
npm run auth:reset
# ketik: RESET AUTH
npm start
```

Script menampilkan path target, menolak target berbahaya, membutuhkan terminal interaktif, mempertahankan `.gitkeep`, dan tidak pernah menyentuh database. Jangan menjalankan reset saat service masih aktif.

## Backoff reconnect dan error 408

Reconnect menggunakan jeda bertingkat: 30 detik, 1 menit, 2 menit, 5 menit, lalu maksimal 10 menit. Counter kembali ke awal setelah koneksi berhasil terbuka. Jika pairing belum registered dan server menutup koneksi dengan 408, log akan menampilkan:

```text
Pairing WhatsApp tidak selesai atau QR kedaluwarsa.
```

Tunggu backoff dan gunakan QR/code berikutnya. Jika masalah berulang, hentikan service, jalankan reset auth manual, pastikan WhatsApp di ponsel terbaru, lalu coba salah satu mode pairing saja.

## Format pengeluaran

Kirim satu transaksi per pesan. Contoh:

- `makan 25000`, `makan 25.000`, `makan Rp25.000`
- `makan 25k`, `makan 25rb`, `makan 25 ribu`
- `belanja 1,5jt`, `belanja 1.5 juta`, `belanja 1500000`
- `25rb makan siang`, `50 ribu bensin`, `bayar listrik 350rb`

Nominal disimpan sebagai integer Rupiah. Pesan dengan nol, nominal negatif, nominal terlalu besar, keterangan kosong, dua nominal, tanggal, atau nomor telepon ditolak.

Kategori: Makanan & Minuman, Kebutuhan Rumah Tangga, Transportasi, Tagihan, Anak, Kesehatan, Pendidikan, Hiburan, Belanja Pribadi, Cicilan & Utang, Sosial & Sedekah, dan Lain-lain. Kata kunci berada di `src/category-rules.js`.

## Perintah bot

- `bantuan`
- `rekap hari ini`
- `rekap bulan ini`
- `rekap Agustus 2026`
- `riwayat`
- `riwayat saya`
- `hapus terakhir`, lalu `konfirmasi hapus <id>` dalam lima menit
- `ping`

Penghapusan bersifat soft delete dan hanya dapat dikonfirmasi pemilik transaksi.

## Backup dan update

```bash
docker compose stop expense-bot
tar -czf expense-bot-backup.tar.gz data auth
docker compose start expense-bot
```

Update tanpa menghapus session:

```bash
git pull
docker compose up -d --build
```

Jangan jalankan `docker compose down -v` dan jangan menghapus folder `auth` sembarangan.

## Troubleshooting

- **QR tidak terlihat:** pastikan `PAIRING_MODE=qr`, buka `docker compose logs -f expense-bot`, dan pastikan internet aktif.
- **Pairing code tidak terlihat:** pastikan `PAIRING_MODE=code` dan `PAIRING_PHONE_NUMBER` valid. Code hanya dibuat sekali per socket; tunggu jadwal reconnect jika socket sudah terputus.
- **HP berhenti di “logging in”:** tunggu disconnect log. Untuk 408 sebelum registered, gunakan reset auth manual lalu pairing ulang. Jangan restart berulang-ulang karena dapat terkena rate limit.
- **Session logged out:** aplikasi tidak reconnect dan tidak menghapus auth. Stop service, jalankan `npm run auth:reset`, lalu pairing ulang.
- **Permission volume:** user container adalah UID 1000 dan harus dapat menulis `./data` serta `./auth`. Pada Linux: `sudo chown -R 1000:1000 data auth`.
- **Database terkunci/rusak:** stop bot, backup file database beserta WAL/SHM, lalu jalankan `sqlite3 data/expenses.db 'PRAGMA integrity_check;'`.
- **Pesan diabaikan:** hanya chat pribadi, teks baru, bukan pesan bot sendiri, dan nomor dalam `ALLOWED_NUMBERS` yang diproses.

## Privasi

Log disconnect hanya memuat status, nama/pesan error, waktu, dan field troubleshooting yang telah disaring. Credential, key, auth state, nomor pairing, dan isi pesan tidak dicatat secara terstruktur. QR dan pairing code memang ditampilkan sementara di terminal agar pairing dapat dilakukan; jangan membagikan log tersebut. Backup folder `auth` sama sensitifnya dengan session login—simpan terenkripsi.
