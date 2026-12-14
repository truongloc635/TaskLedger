// Thông tin client để ghi nhật ký truy cập. Application không nhận cả req (nó không được biết
// express), chỉ nhận { ip, userAgent }. Cùng dạng với identity/present/http/client.js.
export const clientOf = req => ({ ip: req?.ip, userAgent: req?.get?.('user-agent') });
