/**
 * SHA-256 chạy được cả trên Node 20 và trình duyệt (Web Crypto).
 * Trả về "0x" + 64 ký tự hex, đúng định dạng bytes32 trên blockchain và cột CHAR(66) trong MySQL.
 */
const toBytes = input => (typeof input === 'string' ? new TextEncoder().encode(input) : input);

export async function sha256Hex(input) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toBytes(input));
  return '0x' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export const ZERO_HASH = '0x' + '0'.repeat(64);
