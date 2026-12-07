// Chặn chạy script tấn công tới bất kỳ đích nào ngoài máy local (M10-R01).
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertLocalTarget(url) {
  const host = new URL(url).hostname;
  if (!LOCAL.has(host)) throw new Error(`Từ chối: chỉ được tấn công localhost, không được tấn công ${host}`);
  return url;
}
