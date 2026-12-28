// Bảng định tuyến của gateway (GĐ2 microservice): đường dẫn nào thuộc service nào. Thứ tự quan trọng:
// tiền tố dài đứng trước (/api/v1/admin/task-events trước /api/v1/admin).
//
// /internal/... KHÔNG có trong bảng: gateway không bao giờ chuyển API nội bộ ra ngoài.
export const ROUTES = [
  { prefix: '/api/v1/admin/task-events', service: 'task' },
  { prefix: '/api/v1/admin/ledger', service: 'ledger' },
  { prefix: '/api/v1/admin/replica', service: 'task' }, // A GĐ1 bản sao
  { prefix: '/api/v1/admin', service: 'identity' },
  { prefix: '/api/v1/auth', service: 'identity' },
  { prefix: '/api/v1/me', service: 'identity' },
  { prefix: '/api/v1/users', service: 'identity' },
  { prefix: '/api/v1/tasks', service: 'task' },
  { prefix: '/api/v1/archive', service: 'task' },
  { prefix: '/api/v1/attachments', service: 'task' },
  { prefix: '/api/v1/ws-ticket', service: 'task' },
  { prefix: '/api/v1/server-key', service: 'task' },
  { prefix: '/api/v1/replica', service: 'task' }, // A GĐ1 bản sao: node follower
];

/** Service phụ trách một đường dẫn, hoặc null. Khớp cả đoạn: /api/v1/meX không thuộc /api/v1/me. */
export function serviceForPath(pathname) {
  const route = ROUTES.find(
    candidate => pathname === candidate.prefix || pathname.startsWith(candidate.prefix + '/'),
  );
  return route?.service ?? null;
}
