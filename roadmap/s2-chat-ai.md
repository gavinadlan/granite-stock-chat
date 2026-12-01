# Sprint 2 (scoped): Chat AI dengan tool calling

Dasar: `roadmap/sprint-2-ai-chat.md` (arsitektur, format SSE, prompt per task). File ini MENIMPA bagian yang tidak cocok dengan kondisi sekarang:
- Replicate nonaktif (402). Penyedia utama = **IBM watsonx.ai** (paket Lite, `ibm/granite-4-h-small`), Replicate tetap jadi adapter cadangan. Pilihan lewat config/SSM, bukan kode.
- S1-08 belum ada: tool `get_projection` TIDAK didaftarkan; endpoint projection lama dibiarkan apa adanya.
- API sudah HTTP API + JWT (S1-02a) dan DynamoDB `stockai-{stage}` sudah ada (S1-04a).
- Dikerjakan dalam 3 PR berurutan. Satu PR = satu blok PROMPT. Jangan mulai PR berikutnya sebelum yang sebelumnya di-merge.

## Secrets (developer mengisi lewat terminal, CLI tidak pernah melihat nilainya)
- `/stockai/{stage}/watsonx-api-key` (SecureString)
- `/stockai/{stage}/watsonx-project-id` (String)
- `/stockai/{stage}/watsonx-url` (String, mis. https://us-south.ml.cloud.ibm.com)
- `/stockai/{stage}/llm-provider` (String: `watsonx` | `replicate`)

---

## PR S2a: LLM provider + tools + orchestrator + guardrails (non-streaming)

```text
Task S2a (gabungan S2-01, S2-02, S2-03, S2-07). Baca CLAUDE.md, roadmap/s2-chat-ai.md, lalu roadmap/sprint-2-ai-chat.md bagian S2-01, S2-02, S2-03, S2-07. Branch feat/S2a-chat-orchestrator dari main terbaru. Tampilkan rencana singkat dulu, lalu kerjakan.

1. backend/src/llm/: types.ts (sesuai S2-01), watsonx.ts sebagai provider UTAMA: tukar API key ke IAM token (https://iam.cloud.ibm.com/identity/token), cache token di memori sampai ~5 menit sebelum kedaluwarsa, panggil POST {url}/ml/v1/text/chat dengan project_id. Cek di dokumentasi IBM apakah endpoint chat mendukung `tools` (native tool calling) untuk ibm/granite-4-h-small; pakai native bila ada, kalau tidak pakai mode JSON tool-call dari S2-01 poin 3. Tulis temuanmu di docs/AI.md. replicate.ts tetap ada sebagai adapter cadangan. index.ts: factory dari LLM_PROVIDER. Timeout 25 dtk.
2. Tool registry (S2-02) hanya: get_quote, get_technicals, get_history (ringkasan: perubahan %, high/low, bukan ribuan candle), get_news, compare_symbols (opsional bila sederhana). Validasi argumen dengan zod, panggil services yang sudah ada (lewat cache S1-04). Tanpa get_projection.
3. Orchestrator (S2-03): maks 4 langkah, tool paralel, hasil berisi { text, cards[] } di mana card = data asli dari service (tipe quote | technicals | history | news). Normalisasi symbol: huruf kecil, nama perusahaan umum (BCA, Telkom, Apple), dan ticker IDX tanpa .JK.
4. Guardrails (S2-07): system prompt bernomor, jawab dalam bahasa user (deteksi dari pesan terakhir), wajib pakai tool untuk angka, sebut sumber + waktu, tidak ada perintah beli/jual pasti, hasil tool dibungkus delimiter (anti prompt injection dari berita), post-check angka yang tidak berasal dari tool.
5. Endpoint POST /v1/chat (httpApi + JWT, TIDAK publik): body { messages: [{role, content}] (maks 12, panjang dibatasi) } -> { text, cards, usage }. Riwayat dikirim dari client dulu (memori server = PR S2b). Batas 29 dtk HTTP API: kalau LLM lambat, kembalikan error jujur.
6. Error ke client ramah dan tanpa detail teknis (contoh: "Layanan AI sedang tidak tersedia, coba lagi sebentar."); detail (status provider, 402, dll.) hanya di log. Terapkan juga ke pesan projection lama yang sekarang menampilkan "HTTP 402".
7. Frontend: ChatInterface yang ada memanggil POST /v1/chat dan merender cards dengan komponen kartu yang SUDAH ADA (StockCard, TechnicalAnalysisCard, NewsCard, sparkline/chart). Kirim 12 pesan terakhir sebagai konteks. stockMarketAPI.processMessage (keyword routing) jadi fallback hanya bila /v1/chat mengembalikan 503; tandai TODO hapus di S2c. Disclaimer "Bukan nasihat keuangan" dari UI, bukan dari LLM.
8. Test: parser tool-call (native + JSON + repair), orchestrator dengan LLM & tools di-mock (multi-intent "bandingkan BBCA dan BBRI", follow-up "kalau TLKM gimana?" dengan riwayat, bahasa Indonesia vs Inggris, tool gagal -> jawaban jujur), token cache watsonx, handler /v1/chat (401 tanpa token, validasi input).
9. serverless.yml: env dari SSM di atas, IAM tetap minimal. Docs: docs/AI.md (baru), docs/API.md, roadmap/README.md.

Aturan CLAUDE.md berlaku (tanpa Math.random data, tanpa secret di kode/frontend, strict TS, zod). Dependency baru wajib disebut alasannya; jangan pakai SDK IBM bila fetch cukup.
Commit terpisah per bagian: feat(ai): ... [S2a]. JANGAN deploy, JANGAN merge. lint/typecheck/test/build di Node 20. Buka PR.
Ringkasan: file diubah, apakah native tool calling dipakai, cara uji manual, dan perintah SSM yang perlu developer jalankan (tanpa nilai).
```

## PR S2b: Memori percakapan + kuota (S2-05 + S2-09)

```text
Task S2b. Baca roadmap/s2-chat-ai.md dan roadmap/sprint-2-ai-chat.md bagian S2-05 dan S2-09. Branch feat/S2b-conversations dari main terbaru. Rencana singkat, lalu kerjakan.
Simpan percakapan & pesan di tabel stockai-{stage} sesuai S2-05 (cek kepemilikan, cards dipangkas 50KB). Endpoint GET/PATCH/DELETE /v1/conversations... (JWT). POST /v1/chat menerima conversationId opsional: server memuat riwayat dari DB (client tidak lagi mengirim riwayat), membuat percakapan baru bila kosong, judul otomatis. Kuota harian per user (S2-09) dengan pesan jujur saat habis. Test kepemilikan user A vs B dan kuota.
Frontend minimal: daftar percakapan sederhana di /chat (sidebar polesan menyusul di S2c). Commit feat(ai): ... [S2b]. JANGAN deploy/merge. Cek lengkap, buka PR, ringkasan.
```

## PR S2c: Streaming + UI chat baru + eval (S2-04 + S2-06 + S2-08)

```text
Task S2c. Baca roadmap/s2-chat-ai.md dan roadmap/sprint-2-ai-chat.md bagian S2-04, S2-06, S2-08. Branch feat/S2c-streaming-ui dari main terbaru. Rencana dulu dan TUNGGU persetujuan sebelum mengubah UI (ini perubahan visual besar; ikuti design system Granite di roadmap/ui-redesign.md).
Streaming via Lambda Function URL + SSE dengan verifikasi JWT di handler (aws-jwt-verify), CORS hanya origin yang diizinkan. UI chat baru (sidebar riwayat, stop/regenerate/salin, chips saran dwibahasa, markdown aman). Hapus keyword routing lama. Eval set ±40 kasus Indonesia & Inggris dengan tools di-mock. Commit feat(ai|web): ... [S2c]. JANGAN deploy/merge. Cek lengkap, buka PR, ringkasan.
```
