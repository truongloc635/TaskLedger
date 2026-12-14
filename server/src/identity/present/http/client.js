// Lấy thông tin client từ request express để ghi nhật ký. Application không nhận cả req (nó không
// được biết express), chỉ nhận { ip, userAgent }.
export const clientOf = req => ({ ip: req?.ip, userAgent: req?.get?.('user-agent') });
