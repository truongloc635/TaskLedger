// Tiện ích test cho chữ ký hành động (A GĐ6): đóng vai TRÌNH DUYỆT của người dùng.
//
// Trình duyệt thật ký bằng Web Crypto (ECDSA P-256, chữ ký dạng r ‖ s). Ở đây ký bằng node:crypto
// với dsaEncoding 'ieee-p1363', ra đúng cùng dạng, và dựng câu được ký bằng CÙNG hàm
// buildActionStatement của shared/. Server không phân biệt được chữ ký này với chữ ký của trình duyệt.
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  buildActionStatement,
  computeFormHash,
  computeReasonHash,
  computeSubmissionHash,
  ZERO_HASH,
} from '@taskledger/shared';
import { query } from '../src/platform/pool.js';

/** Cặp khóa ký mới: khóa công khai dạng JWK (lưu vào users.signing_public_key) và khóa bí mật. */
export function generateSigningKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  return { signingPublicKey: { kty, crv, x, y }, signingPrivateKey: privateKey };
}

/**
 * Ký một hành động như trình duyệt của `user` sẽ ký.
 * @param {{ id: string, signingPrivateKey: import('node:crypto').KeyObject }} user
 * @returns {{ value: string, signedAt: string }}
 */
export function signActionAs(user, { taskId, action, dataHash, signedAt = new Date().toISOString() }) {
  const statement = buildActionStatement({ taskId, action, actorId: user.id, dataHash, signedAt });
  const signatureBytes = sign('sha256', Buffer.from(statement, 'utf8'), {
    key: user.signingPrivateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return { value: signatureBytes.toString('base64'), signedAt };
}

async function findAttachmentHashes(attachmentIds = []) {
  const attachmentHashes = [];
  for (const attachmentId of attachmentIds) {
    const [attachmentRow] = await query('SELECT sha256 FROM attachments WHERE id = ?', [attachmentId]);
    if (attachmentRow) attachmentHashes.push(attachmentRow.sha256);
  }
  return attachmentHashes;
}

/** Đường dẫn API -> tên hành động trong nhật ký (chỉ "submissions" là khác tên). */
const ACTION_BY_ENDPOINT = { submissions: 'submit' };

/**
 * dataHash mà người dùng sẽ ký cho một hành động, tính y như trình duyệt tính.
 * Body cố ý sai (test 400) thì có thể không tính được: khi đó ký 32 byte 0, đằng nào server cũng từ
 * chối body đó trước khi tới bước kiểm chữ ký.
 */
async function computeSignedDataHash(taskId, action, body) {
  try {
    if (action === 'feedback' || action === 'rework') return await computeReasonHash(body.encReason);
    if (action === 'submit') {
      const [versionRow] = await query(
        'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM submissions WHERE task_id = ?',
        [taskId],
      );
      return await computeSubmissionHash({
        taskId,
        version: Number(versionRow.next_version),
        encContent: body.encContent,
        attachmentHashes: await findAttachmentHashes(body.attachmentIds),
      });
    }
  } catch {
    return ZERO_HASH;
  }
  return ZERO_HASH; // accept, complete, cancel
}

/** Body của hành động kèm chữ ký đúng. Body đã có `signature` thì giữ nguyên (test chữ ký sai). */
export async function signActionBody(user, taskId, endpoint, body = {}) {
  if (!user.signingPrivateKey || (body && 'signature' in body)) return body;
  const action = ACTION_BY_ENDPOINT[endpoint] ?? endpoint;
  const dataHash = await computeSignedDataHash(taskId, action, body ?? {});
  return { ...body, signature: signActionAs(user, { taskId, action, dataHash }) };
}

/** Body tạo nhiệm vụ kèm chữ ký của Lãnh đạo trên formHash (tính y như trình duyệt). */
export async function signTaskBody(leaderUser, body) {
  if (!leaderUser.signingPrivateKey || 'signature' in body || !body.members?.map) return body;
  let formHash = ZERO_HASH;
  try {
    formHash = await computeFormHash({
      encTitle: body.encTitle,
      encDescription: body.encDescription,
      attachmentHashes: await findAttachmentHashes(body.attachmentIds),
      classification: body.classification,
      deadlineSeconds: body.deadline,
      memberIds: body.members.map(member => member.userId),
      submitterId: body.submitterId,
    });
  } catch {
    // body cố ý sai: server trả 400 trước khi kiểm chữ ký
  }
  return {
    ...body,
    signature: signActionAs(leaderUser, { taskId: body.id, action: 'create', dataHash: formHash }),
  };
}
