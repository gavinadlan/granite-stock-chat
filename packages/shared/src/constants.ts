// Plain values shared by frontend and backend. No zod here: importing this module must stay cheap for the
// browser bundle (use '@stockai/shared/constants' there; the schemas live in index.ts).

/**
 * IDX tickers that can be typed without the .JK suffix (frontend input and chat tools). Guessing from the
 * first letters sent US tickers such as INTC and ADBE to the wrong exchange, so this is an explicit list;
 * tickers also used in the US (CTRA, ESSA, BIRD, ...) are left out and need an explicit ".JK".
 * S4-01 replaces this with full IDX symbol data.
 */
export const IDX_TICKERS: ReadonlySet<string> = new Set(
  `AALI ADHI ADMR ADRO AKRA AMMN AMRT ANTM ARTO ASII ASSA BBCA BBNI BBRI BBTN BBYB BDMN BJBR BJTM BMRI
   BNGA BNLI BREN BRIS BRPT BSDE BTPS BUKA BUMI CMRY CPIN CUAN DMAS DSNG EMTK ERAA EXCL GGRM GIAA GOTO
   HMSP HRUM ICBP INCO INDF INKP INTP ISAT ITMG JPFA JSMR KAEF KLBF LPKR LPPF LSIP MAPA MAPI MBMA MDKA
   MEDC MIKA MNCN MYOR NCKL NISP PGAS PGEO PNBN PTBA PTPP PWON SCMA SIDO SMGR SMRA SRTG SSMS TAPG TBIG
   TINS TKIM TLKM TOWR TPIA ULTJ UNTR UNVR WIKA WSKT`.split(/\s+/),
);

/** Chat limits: messages of a conversation the model sees (newest, incl. the new one), characters per message. */
export const CHAT_MAX_MESSAGES = 12;
export const CHAT_MAX_CHARS = 2000;
