// Indonesian stock detection utilities

import { IDX_TICKERS } from '@stockai/shared/constants';
import { STOCK_SYMBOL_CONSTANTS } from './constants';

/** True for known IDX tickers written without an exchange suffix. */
export function isIndonesianStock(symbol: string): boolean {
  return IDX_TICKERS.has(symbol.toUpperCase());
}

/**
 * Generates all possible symbol formats for a given symbol
 */
export function generateSymbolFormats(symbol: string): string[] {
  const formats = [symbol]; // Original format
  
  // If it's a 4-character symbol without exchange suffix
  if (symbol.length === STOCK_SYMBOL_CONSTANTS.INDONESIAN_LENGTH && !symbol.includes('.')) {
    // Add common exchange suffixes
    const exchangeSuffixes = ['.JK', '.TO', '.L', '.HK', '.SG', '.AX', '.T', '.DE', '.PA', '.MC'];
    formats.push(...exchangeSuffixes.map(suffix => `${symbol}${suffix}`));
  }
  
  // If it already has a suffix, also try without suffix
  if (symbol.includes('.')) {
    const baseSymbol = symbol.split('.')[0];
    if (baseSymbol.length === STOCK_SYMBOL_CONSTANTS.INDONESIAN_LENGTH) {
      formats.push(baseSymbol);
    }
  }
  
  return formats;
}

/**
 * Formats symbol with appropriate exchange suffix
 */
export function formatSymbol(symbol: string): string {
  const cleanSymbol = symbol.toUpperCase().trim();
  
  // If already has exchange suffix, return as is
  if (cleanSymbol.includes('.')) {
    return cleanSymbol;
  }
  
  if (isIndonesianStock(cleanSymbol)) {
    return `${cleanSymbol}.JK`;
  }
  
  return cleanSymbol;
}
