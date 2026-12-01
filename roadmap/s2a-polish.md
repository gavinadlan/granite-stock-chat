# S2a-polish: tampilan jawaban AI + disiplin jawaban (sebelum merge PR #10)

Temuan uji live (dev, 2 Des 2026, model ibm/granite-4-h-small):
1. Markdown tampil mentah (`**...**`, tabel `|---|`): UI belum merender markdown.
2. Teks mengulang semua angka yang sudah ada di kartu (harga, buka, high, low, volume) dan menulis waktu dalam UTC ("2026-12-01 09:14:43 UTC").
3. Angka karangan: pada "bandingkan BBCA sama BBRI sebulan terakhir", model menulis "volume rata-rata 143 juta / 176 juta", yang sebenarnya volume harian BBCA & TLKM dari giliran sebelumnya. Post-check menangkapnya, tapi harus dicegah.
4. "What is NVDA's RSI?" dijawab dalam bahasa Indonesia (terbawa riwayat).
5. Disclaimer muncul berulang (per jawaban + kartu teknikal + footer composer).

## PROMPT
```text
Task S2a-polish. Baca CLAUDE.md, roadmap/s2a-polish.md, roadmap/ui-redesign.md (design system Granite). Kerjakan di branch feat/S2a-chat-orchestrator (PR #10). Rencana singkat, lalu kerjakan.

A. Render jawaban (frontend)
1. Render teks asisten dengan react-markdown + remark-gfm (tarik maju dari S2c; tanpa raw HTML, link eksternal target=_blank rel=noopener). Komponen AnswerMarkdown dipakai juga nanti di S2c. Sebut alasan dependency di ringkasan; muat lazy bersama halaman chat bila bisa, supaya bundle landing tidak bertambah (bundle utama sekarang 515 kB, kembalikan ke < 470 kB dengan memecah route /chat ke chunk sendiri).
2. Tipografi jawaban mengikuti token Granite, bukan plugin prose default: paragraf ukuran body, line-height ~1.6, lebar maksimal ~68ch; bold = weight 600 tanpa warna; list dengan marker kecil warna muted; heading di jawaban = Archivo condensed 600, hanya sedikit lebih besar dari body; tabel ringkas: header muted, garis pemisah tipis, angka rata kanan dengan tabular-nums, scroll horizontal di mobile, tanpa zebra/shadow.
3. Urutan dalam satu jawaban: teks ringkas -> kartu data. Dua kartu sejenis (mis. dua HistoryCard pada perbandingan) tampil berdampingan 2 kolom di >= md, bertumpuk di mobile.
4. Disclaimer: satu baris kecil per jawaban yang berisi data/analisis, TIDAK digandakan bila kartu di jawaban itu sudah punya disclaimer sendiri. Footer di bawah composer tetap. "Answered by <model>" digabung di baris meta yang sama dengan disclaimer, muted.

B. Disiplin jawaban (backend, system prompt v2 + guardrails)
5. Bahasa: tentukan bahasa dari pesan user TERAKHIR saja (bukan riwayat); sisipkan instruksi eksplisit "Reply in <language>" di akhir system prompt per request. Test: riwayat Indonesia + pesan terakhir Inggris -> jawaban Inggris.
6. Panjang & isi: 2–5 kalimat atau maks ~5 poin; jangan menyalin ulang angka yang sudah ditampilkan kartu; pilih 1–3 angka yang paling relevan lalu jelaskan artinya. Jangan membuat tabel bila kartu sudah menampilkan datanya (tabel hanya untuk perbandingan > 2 simbol atau bila tidak ada kartu). Jangan menulis timestamp/UTC; kartu sudah menampilkan sumber & waktu (cukup "data Yahoo Finance, tertunda" bila perlu).
7. Grounding: angka hanya boleh berasal dari hasil tool PADA GILIRAN INI. Hasil tool giliran sebelumnya tidak dikirim ulang sebagai data mentah (hanya teks jawaban lama). Untuk perbandingan, ringkasan get_history harus memuat semua angka yang wajar ditanyakan (awal, akhir, perubahan, high/low + tanggalnya, rata-rata volume periode) supaya model tidak mengarang.
8. Format angka sesuai bahasa jawaban: Indonesia = "Rp6.075", "+2,10%"; Inggris = "$164.45", "+2.10%". Lebih baik model menyalin string yang sudah diformat dari hasil tool (tambahkan field formatted di hasil tool) daripada memformat sendiri.
9. Post-check: bila masih ada angka tak berdasar, pertahankan catatan yang ada (jangan hapus), dan log metric. Tambah test untuk kasus volume dari giliran sebelumnya.

C. Test & docs
10. Test komponen AnswerMarkdown (bold, list, tabel, link, tanpa HTML mentah), urutan & grid kartu, disclaimer tidak ganda. Test prompt/bahasa/grounding di backend. Update docs/AI.md (prompt v2) dan roadmap.
Commit terpisah A dan B: feat(web): ... [S2a] / feat(ai): ... [S2a]. Node 20 lint/typecheck/test/build. Push ke PR #10, JANGAN merge/deploy.
Ringkasan: file diubah, ukuran bundle sebelum/sesudah, contoh jawaban baru untuk 4 pertanyaan uji (pakai LLM mock), langkah uji manual.
```
