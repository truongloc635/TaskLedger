// Schema khóa công khai ECDH/ECDSA P-256 dạng JWK, đúng như Web Crypto exportKey('jwk') trả về.
// Dùng chung: identity (khóa của người dùng) và nhiệm vụ (khóa tạm ephPub khi bọc khóa nhiệm vụ).
// .strict() đồng thời chặn gửi nhầm khóa BÍ MẬT (JWK của khóa bí mật có thêm trường "d").
import { z } from 'zod';

const b64url = z.string().regex(/^[A-Za-z0-9_-]+$/, 'Phải là chuỗi base64url');

export const publicKeySchema = z
  .object({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: b64url.length(43), // 32 byte
    y: b64url.length(43),
    ext: z.boolean().optional(),
    key_ops: z.array(z.string().max(20)).max(4).optional(),
  })
  .strict();
