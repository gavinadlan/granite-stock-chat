# UI-05: Ganti tipografi ke Archivo (variable width)

Keputusan: Archivo variable (sumbu `wdth` 62-125, `wght` 100-900, OFL) menggantikan IBM Plex Sans + Plex Sans Condensed. Satu keluarga:
- Teks/UI: `wdth` 100, berat 400/500/600.
- Judul, ticker strip, harga besar, label kartu: `wdth` 75 (semi-condensed), berat 600/700.
- Angka di tabel, ticker, kartu, legend chart: `font-variant-numeric: tabular-nums` supaya kolom tidak bergoyang.

## PROMPT
```text
Task UI-05. Baca CLAUDE.md, roadmap/ui-05-font.md, roadmap/ui-redesign.md (token Granite). Branch feat/UI-05-archivo dari main terbaru. Rencana singkat, lalu kerjakan.
1. Ganti @fontsource/ibm-plex-sans dan @fontsource/ibm-plex-sans-condensed dengan @fontsource-variable/archivo (subset latin, yang memuat sumbu wdth; cek nama paket dan file CSS yang benar untuk width axis). Hapus dependency Plex yang tidak terpakai. Self-host, tanpa Google Fonts CDN.
2. Tailwind: fontFamily.sans = Archivo Variable + fallback sistem; utilitas `font-condensed` = font-stretch 75% (atau font-variation-settings 'wdth' 75). Ganti semua pemakaian font Plex Condensed dengan utilitas ini. Atur `font-feature-settings`/tabular-nums untuk elemen angka (TickerStrip, StockCard, tabel data chart, RsiMeter, kartu teknikal).
3. Sesuaikan skala tipe bila metrik Archivo membuat layout bergeser (tinggi baris, letter-spacing judul condensed, lebar ticker). Jangan mengubah warna, layout, atau komponen lain.
4. lightweight-charts membaca font lewat opsi: set fontFamily chart ke Archivo agar sumbu dan legend konsisten.
5. favicon/logo SVG tidak berisi teks; Logo wordmark (bila berupa teks) ikut Archivo condensed.
6. preload hanya file font utama di index.html bila memang meningkatkan LCP; ukur ukuran bundle font sebelum/sesudah dan cantumkan di ringkasan.
7. Update roadmap/ui-redesign.md bagian tipografi. Snapshot/test yang bergantung pada nama font diperbarui.
Commit: feat(web): switch typography to Archivo variable [UI-05]. JANGAN merge/deploy. lint/typecheck/test/build Node 20. Buka PR.
Ringkasan: file diubah, ukuran font sebelum/sesudah, halaman yang perlu dicek visual.
```
