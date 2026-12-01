// Guardrails around the model (pure functions): language detection, tool-result delimiters against prompt
// injection, and a post-check for numbers in the answer that no tool result (or the user) supplied.

export type Language = 'id' | 'en';

const ID_WORDS = new Set(
  `yang dan atau berapa harga saham gimana bagaimana kalau kalo apa apakah ini itu dong sih berita bandingkan
   bandingin tolong dengan untuk hari sekarang terbaru gak nggak enggak aja saja tadi sama juga minggu bulan tahun
   naik turun beli jual analisis teknikal tentang ada bisa mau ingin lagi kenapa mengapa seperti punya buat
   halo hai makasih terima kasih iya ya oke sip siap selamat pagi siang sore malam`.split(/\s+/),
);
const EN_WORDS = new Set(
  `the and or what is are how much price stock stocks news compare please with for today now latest about can
   could would should show me tell give of to in on this that it its was were do does why which buy sell
   hello hi hey thanks thank yes okay`.split(/\s+/),
);

/** Indonesian or English from the words of one message; null when the message gives no clear signal ("ok", "AAPL"). */
export function detectLanguage(text: string): Language | null {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  let id = 0;
  let en = 0;
  for (const w of words) {
    if (ID_WORDS.has(w)) id++;
    if (EN_WORDS.has(w)) en++;
  }
  return id > en ? 'id' : en > id ? 'en' : null;
}

/**
 * Reply language: the last user message decides. A short or ambiguous one ("ok", "AAPL") follows the latest
 * earlier user message with a clear language, and defaults to Indonesian when there is none (or no history).
 */
export function chooseLanguage(messages: { role: string; content: string }[]): Language {
  const userTexts = messages.filter((m) => m.role === 'user').map((m) => m.content).reverse();
  for (const text of userTexts) {
    const lang = detectLanguage(text);
    if (lang) return lang;
  }
  return 'id';
}

/**
 * Tool output as the model sees it. `</` is escaped inside the JSON (still valid JSON), so text from a news
 * article can never close the tag and pose as instructions outside the data block.
 */
export function wrapToolResult(name: string, payload: unknown): string {
  const json = JSON.stringify(payload).replace(/<\//g, '<\\/');
  return `<tool_result name="${name}">\n${json}\n</tool_result>`;
}

const NUMBER_TOKEN = /\d+(?:[.,]\d+)*/g;
const SCALES = [1, 1e3, 1e6, 1e9, 1e12];

/** Both readings of a token: "9.875" is 9.875 (en) or 9875 (id); "1,234.5" is 1234.5. */
function readings(token: string): { value: number; decimals: number }[] {
  const out: { value: number; decimals: number }[] = [];
  const add = (s: string) => {
    const v = Number(s);
    if (Number.isFinite(v)) out.push({ value: v, decimals: s.includes('.') ? s.split('.')[1].length : 0 });
  };
  add(token.replace(/,/g, '')); // en: comma groups thousands
  add(token.replace(/\./g, '').replace(',', '.')); // id: dot groups thousands, comma is the decimal mark
  return out;
}

function collectNumbers(value: unknown, into: number[]): void {
  if (typeof value === 'number' && Number.isFinite(value)) into.push(value);
  else if (typeof value === 'string') for (const t of value.match(NUMBER_TOKEN) ?? []) into.push(...readings(t).map((r) => r.value));
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, into));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectNumbers(v, into));
}

const isYear = (token: string) => /^(19|20)\d{2}$/.test(token);

/**
 * Numbers in `answer` with 3 or more digits that match no value in `sources` (tool results and user text),
 * allowing for rounding to the digits shown and for thousand/million/billion/trillion abbreviations.
 */
export function findUngroundedNumbers(answer: string, sources: unknown[]): string[] {
  const known: number[] = [];
  collectNumbers(sources, known);
  const abs = known.map(Math.abs);
  const suspects: string[] = [];
  for (const token of answer.match(NUMBER_TOKEN) ?? []) {
    if (token.replace(/\D/g, '').length < 3 || isYear(token)) continue;
    const grounded = readings(token).some(({ value, decimals }) =>
      abs.some((v) => SCALES.some((s) => Math.abs(Number((v / s).toFixed(decimals)) - value) < 1e-9)),
    );
    if (!grounded) suspects.push(token);
  }
  return [...new Set(suspects)];
}

export const GROUNDING_NOTE: Record<Language, string> = {
  id: 'Catatan: sebagian angka di jawaban ini tidak ditemukan langsung di data sumber. Gunakan angka di kartu data.',
  en: 'Note: some numbers in this answer were not found directly in the source data. Rely on the numbers in the data cards.',
};
