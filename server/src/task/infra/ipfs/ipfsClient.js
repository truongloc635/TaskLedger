// Gọi node IPFS (kubo) qua HTTP API của nó (A GĐ1 bản sao). Dùng fetch có sẵn của Node, không thêm
// thư viện: chỉ cần 4 lệnh.
//
// - API của kubo chỉ nhận POST, kể cả lệnh đọc.
// - API này là quyền QUẢN TRỊ node (thêm, gỡ ghim...): docker-compose.yml chỉ mở nó trong mạng docker
//   và 127.0.0.1, không bao giờ ra Internet. Ra ngoài chỉ có cổng swarm 4001, và cổng đó chỉ nói chuyện
//   với node có cùng swarm key (mạng IPFS riêng).
// - Không gọi được IPFS (node tắt, sai địa chỉ) thì báo UNAVAILABLE (503), giống chain tắt ở ledger.
import { appError, ERROR_KIND } from '../../../platform/errors.js';
import { config } from '../../../platform/config.js';

const REQUEST_TIMEOUT_MS = 30_000;

async function callIpfs(command, params = {}, body = undefined) {
  const url = new URL(`/api/v0/${command}`, config.replica.ipfsApiUrl);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  let response;
  try {
    response = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw appError(
      ERROR_KIND.UNAVAILABLE,
      'REPLICA_UNAVAILABLE',
      `Không gọi được node IPFS tại ${config.replica.ipfsApiUrl}: ${error.cause?.code ?? error.message}`,
    );
  }
  if (!response.ok) {
    // kubo trả lỗi dạng { Message, Code, Type }
    const detail = await response.text().catch(() => '');
    throw appError(
      ERROR_KIND.UNAVAILABLE,
      'REPLICA_UNAVAILABLE',
      `IPFS từ chối lệnh ${command} (${response.status}): ${detail.slice(0, 200)}`,
    );
  }
  return response;
}

/**
 * Đưa các byte lên IPFS và ghim lại trên node của server. Trả về CID.
 * cid-version=1, raw-leaves: định dạng CID hiện đại; cùng nội dung và cùng tham số thì ra cùng CID ở
 * mọi node, nên follower tự kiểm được nội dung nhận về đúng là cái server đã đưa lên.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function addAndPin(bytes) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/json' }), 'bundle.json');
  const response = await callIpfs(
    'add',
    { 'cid-version': 1, 'raw-leaves': true, pin: true, quieter: true },
    form,
  );
  const { Hash: cid } = await response.json();
  return cid;
}

/** Đọc nội dung một CID (test và công cụ kiểm dùng). */
export async function catBytes(cid) {
  const response = await callIpfs('cat', { arg: cid });
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Tình trạng node: mã node (peer ID, follower dùng để nối vào) và số node đang nối tới.
 * @returns {Promise<{ peerId: string, connectedPeers: number }>}
 */
export async function getNodeStatus() {
  const identity = await (await callIpfs('id')).json();
  const { Peers: peers } = await (await callIpfs('swarm/peers')).json();
  return { peerId: identity.ID, connectedPeers: peers?.length ?? 0 };
}
