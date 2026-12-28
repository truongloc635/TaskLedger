// npm run replica:follow: NODE FOLLOWER của bản sao IPFS (A GĐ1 bản sao). Chạy trên máy của BÊN KHÁC
// (không phải VPS), cạnh một node kubo riêng (deploy/replica-follower/docker-compose.yml).
//
// Mỗi lượt:
//   1. Hỏi server gói mới nhất: GET /api/v1/replica/head (kèm REPLICA_FOLLOWER_TOKEN).
//   2. Lần ngược theo prevCid từ gói mới nhất về tới gói đang giữ. Gói được kéo qua node kubo CỦA MÌNH,
//      từ mạng IPFS riêng; IPFS tự kiểm nội dung khớp CID nên không ai tráo được nội dung giữa đường.
//   3. Kiểm từng gói (cũ trước): nội dung và chuỗi hash bên trong (verifyReplicaBundle), chữ ký server
//      bằng khóa đã ghi nhớ lần đầu (isReplicaSignedBy), nối tiếp đúng gói đang giữ
//      (verifyReplicaContinuation).
//      Gói v2 (A GĐ2) kiểm thêm: chữ ký người làm trên từng hành động (verifyReplicaUserSignatures),
//      khóa ký của từng người nối tiếp giữa các gói (checkReplicaUserKeys), và từng file đính kèm kéo
//      về đúng SHA-256 server đã ghi.
//   4. Đạt thì GHIM gói (và các file của nó) vào node của mình và ghi vào file trạng thái.
//   5. Không đạt thì KHÔNG nhận, ghi cảnh báo vào file trạng thái và dừng nhận gói mới: các gói đã giữ
//      là bằng chứng lịch sử trước khi bị viết lại.
//
// Follower KHÔNG BAO GIỜ gỡ ghim: không có dòng code nào gọi pin/rm. Server không ra lệnh được cho nó,
// chỉ công bố gói mới; follower tự quyết có nhận hay không. (Vì vậy không dùng IPFS Cluster: pinset của
// Cluster đồng bộ hai chiều, kẻ chiếm VPS gỡ ghim ở đó là lan sang mọi node.)
//
// Cấu hình: deploy/replica-follower/.env (xem .env.example cùng thư mục).
//   npm run replica:follow             chạy mãi, mỗi REPLICA_FOLLOW_INTERVAL_SECONDS giây một lượt
//   npm run replica:follow -- --once   chạy một lượt rồi thoát (mã thoát 2 nếu có cảnh báo)
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  verifyReplicaBundle,
  verifyReplicaContinuation,
  isReplicaSignedBy,
  verifyReplicaUserSignatures,
  checkReplicaUserKeys,
  replicaHeaderOf,
  serverKeyIdFor,
} from '@taskledger/shared';
import { ROOT, parseEnv } from './lib.mjs';

const FOLLOWER_DIR = path.join(ROOT, 'deploy', 'replica-follower');
// --env <file>: chạy nhiều follower trên một máy (ví dụ một theo bản dev, một theo VPS), mỗi cái một
// file cấu hình, một file trạng thái, một node kubo riêng (FOLLOWER_PROJECT, xem docker-compose.yml).
const envArgIndex = process.argv.indexOf('--env');
const envFile =
  envArgIndex > 0 ? path.resolve(ROOT, process.argv[envArgIndex + 1] ?? '') : path.join(FOLLOWER_DIR, '.env');
if (envArgIndex > 0 && !existsSync(envFile)) {
  console.error(`Không thấy file cấu hình ${envFile}.`);
  process.exit(1);
}
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const setting = (name, fallback = '') => process.env[name] || fileEnv[name] || fallback;

const settings = {
  serverUrl: setting('REPLICA_SERVER_URL').replace(/\/+$/, ''),
  token: setting('REPLICA_FOLLOWER_TOKEN'),
  ipfsApiUrl: setting('REPLICA_IPFS_API_URL', 'http://127.0.0.1:5101'),
  // Node kubo của follower nối tới node của server ở đâu. Mặc định: tên máy của REPLICA_SERVER_URL,
  // cổng 4001. Chạy thử trên cùng một máy thì đặt REPLICA_PEER_HOST=host.docker.internal.
  peerHost: setting('REPLICA_PEER_HOST'),
  peerPort: Number(setting('REPLICA_PEER_PORT', '4001')),
  stateFile: path.resolve(
    ROOT,
    setting('REPLICA_STATE_FILE', 'deploy/replica-follower/state/replica-state.json'),
  ),
  intervalSeconds: Number(setting('REPLICA_FOLLOW_INTERVAL_SECONDS', '300')),
};
const runOnce = process.argv.includes('--once');

if (!settings.serverUrl || !settings.token) {
  console.error(
    'Thiếu REPLICA_SERVER_URL hoặc REPLICA_FOLLOWER_TOKEN. Chép deploy/replica-follower/.env.example thành .env rồi điền.',
  );
  process.exit(1);
}

const log = message => console.log(`[follower ${new Date().toISOString()}] ${message}`);

// ---------- file trạng thái ----------
// { serverKey: { keyId, publicKey }, bundles: [phần đầu các gói đã ghim, kèm cid],
//   userKeyIds: { userId: mã khóa ký đã ghi nhớ }, files: { cid: sha256 đã kiểm }, alert: null | {...} }

function loadState() {
  const empty = { serverKey: null, bundles: [], userKeyIds: {}, files: {}, alert: null };
  if (!existsSync(settings.stateFile)) return empty;
  return { ...empty, ...JSON.parse(readFileSync(settings.stateFile, 'utf8')) };
}

/** Ghi ra file tạm rồi đổi tên: máy tắt ngang lúc đang ghi thì vẫn còn bản cũ nguyên vẹn. */
function saveState(state) {
  mkdirSync(path.dirname(settings.stateFile), { recursive: true });
  const temporaryFile = `${settings.stateFile}.tmp`;
  writeFileSync(temporaryFile, JSON.stringify(state, null, 2));
  renameSync(temporaryFile, settings.stateFile);
}

function raiseAlert(state, reason, message, cid = null) {
  state.alert = { at: new Date().toISOString(), reason, message, cid };
  saveState(state);
  console.error(`\n!!! CẢNH BÁO BẢN SAO (${reason}): ${message}`);
  console.error('!!! Follower ngừng nhận gói mới. Các gói đã ghim được giữ nguyên làm bằng chứng.');
  console.error(
    `!!! Xem ${settings.stateFile}. Điều tra xong, xóa mục "alert" trong file đó để chạy tiếp.\n`,
  );
}

// ---------- gọi server và node kubo của mình ----------

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok)
    throw new Error(`${url} trả ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

async function callOwnIpfs(command, params, timeoutMs = 30_000) {
  const url = new URL(`/api/v0/${command}`, settings.ipfsApiUrl);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`IPFS ${command}: ${(await response.text()).slice(0, 200)}`);
  return response;
}

/** Địa chỉ libp2p của node server, dựng từ tên máy và mã node (peer ID) server báo. */
function serverPeerAddress(peerId) {
  const host = settings.peerHost || new URL(settings.serverUrl).hostname;
  const protocol = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? 'ip4' : 'dns4';
  return `/${protocol}/${host}/tcp/${settings.peerPort}/p2p/${peerId}`;
}

const sha256Of = bytes => '0x' + createHash('sha256').update(bytes).digest('hex');

/**
 * Ghim các file đính kèm của một gói rồi đọc lại, so SHA-256 với SHA-256 server ghi lúc nhận file.
 * CID đã đảm bảo nội dung không bị tráo giữa đường; so SHA-256 để chắc CID server khai đúng là file đó.
 * File đã kiểm ở gói trước (cùng CID) thì bỏ qua.
 * @returns {Promise<{ ok: true, pinned: number, problems: object[] } | { ok: false, message: string, cid: string }>}
 */
async function pinBundleFiles(state, bundle) {
  let pinned = 0;
  const problems = [];
  for (const file of bundle.files ?? []) {
    if (file.status !== 'OK') {
      problems.push(file); // server báo file mất hay hỏng trên đĩa của nó: ghi nhận, không có gì để kéo
      continue;
    }
    if (state.files[file.cid] === file.sha256.toLowerCase()) continue;
    await callOwnIpfs('pin/add', { arg: file.cid }, 300_000);
    const bytes = new Uint8Array(await (await callOwnIpfs('cat', { arg: file.cid }, 300_000)).arrayBuffer());
    if (sha256Of(bytes) !== file.sha256.toLowerCase()) {
      return {
        ok: false,
        cid: file.cid,
        message: `File ${file.attachmentId}: nội dung không khớp SHA-256 ghi trong gói.`,
      };
    }
    state.files[file.cid] = file.sha256.toLowerCase();
    pinned++;
  }
  return { ok: true, pinned, problems };
}

/** Kéo một gói qua node kubo của mình (node tự tìm gói trong mạng riêng) rồi đọc JSON. */
async function fetchBundle(cid) {
  const response = await callOwnIpfs('cat', { arg: cid }, 120_000);
  return JSON.parse(await response.text());
}

// ---------- một lượt ----------

/** @returns {Promise<'ok' | 'alert' | 'error'>} */
async function followOnce() {
  const state = loadState();
  if (state.alert) {
    console.error(`Đang có cảnh báo chưa xử lý (${state.alert.reason}): ${state.alert.message}`);
    return 'alert';
  }

  const { head, ipfsPeerId } = await getJson(`${settings.serverUrl}/api/v1/replica/head`, {
    Authorization: `Bearer ${settings.token}`,
  });

  // Khóa server: tin ở lần đầu rồi ghi nhớ (như SSH). Sau này gói ký bằng khóa khác là cảnh báo.
  if (!state.serverKey) {
    const { publicKey, keyId } = await getJson(`${settings.serverUrl}/api/v1/server-key`);
    if ((await serverKeyIdFor(publicKey)) !== keyId)
      throw new Error('Server trả khóa công khai không khớp keyId.');
    state.serverKey = { keyId, publicKey };
    saveState(state);
    log(`Ghi nhớ khóa server lần đầu: ${keyId}`);
  }

  const held = state.bundles.at(-1) ?? null;
  if (!head) {
    if (held) {
      raiseAlert(
        state,
        'SERVER_LOST_LOG',
        `Server báo chưa có gói nào, nhưng follower đang giữ ${held.seq} gói: sổ gói trên server đã bị xóa hoặc thay.`,
      );
      return 'alert';
    }
    log('Server chưa có gói nào.');
    return 'ok';
  }
  if (held && head.seq < held.seq) {
    raiseAlert(
      state,
      'SERVER_ROLLED_BACK',
      `Server báo gói mới nhất là số ${head.seq}, follower đã giữ tới số ${held.seq}: dữ liệu trên server đã bị lùi lại.`,
    );
    return 'alert';
  }
  if (held && head.seq === held.seq) {
    if (head.cid !== held.cid) {
      raiseAlert(
        state,
        'FORK',
        `Gói số ${head.seq} trên server có CID khác gói follower đang giữ.`,
        head.cid,
      );
      return 'alert';
    }
    log(`Đã đủ: đang giữ ${held.seq} gói, tới dòng #${held.lastEventId}.`);
    return 'ok';
  }

  // Nối node của mình vào node server (lỗi thì vẫn thử kéo: có thể đã nối sẵn qua đường khác)
  if (ipfsPeerId) {
    const address = serverPeerAddress(ipfsPeerId);
    await callOwnIpfs('swarm/connect', { arg: address }).catch(error =>
      log(`Chưa nối được tới ${address}: ${error.message}`),
    );
  }

  // Lần ngược từ gói mới nhất về tới gói ngay sau gói đang giữ
  const pending = [];
  let cid = head.cid;
  const firstSeqNeeded = (held?.seq ?? 0) + 1;
  while (cid) {
    const bundle = await fetchBundle(cid);
    pending.unshift({ cid, bundle });
    if (bundle.seq <= firstSeqNeeded) break;
    cid = bundle.prevCid;
  }

  let previous = held;
  for (const { cid: bundleCid, bundle } of pending) {
    const selfCheck = await verifyReplicaBundle(bundle);
    if (!selfCheck.ok) {
      raiseAlert(state, selfCheck.reason, `Gói ${bundleCid}: ${selfCheck.message}`, bundleCid);
      return 'alert';
    }
    if (!(await isReplicaSignedBy(bundle, state.serverKey.publicKey))) {
      raiseAlert(
        state,
        'BAD_SIGNATURE',
        `Gói số ${bundle.seq} không có chữ ký đúng của khóa server đã ghi nhớ (${state.serverKey.keyId}). Server bị thay khóa, hoặc gói bị giả.`,
        bundleCid,
      );
      return 'alert';
    }
    const continuation = verifyReplicaContinuation(previous, bundle);
    if (!continuation.ok) {
      raiseAlert(state, continuation.reason, continuation.message, bundleCid);
      return 'alert';
    }
    const userSignatures = await verifyReplicaUserSignatures(bundle);
    if (!userSignatures.ok) {
      raiseAlert(state, userSignatures.reason, `Gói số ${bundle.seq}: ${userSignatures.message}`, bundleCid);
      return 'alert';
    }
    const userKeys = await checkReplicaUserKeys(state.userKeyIds, bundle);
    if (!userKeys.ok) {
      raiseAlert(state, userKeys.reason, `Gói số ${bundle.seq}: ${userKeys.message}`, bundleCid);
      return 'alert';
    }
    const fileResult = await pinBundleFiles(state, bundle);
    if (!fileResult.ok) {
      raiseAlert(state, 'FILE_MISMATCH', `Gói số ${bundle.seq}: ${fileResult.message}`, fileResult.cid);
      return 'alert';
    }
    for (const file of fileResult.problems) {
      log(`  Chú ý: server báo file ${file.attachmentId} ${file.status} (không có bản sao).`);
    }

    await callOwnIpfs('pin/add', { arg: bundleCid }, 120_000);
    state.userKeyIds = userKeys.knownKeyIds;
    const accepted = { ...replicaHeaderOf(bundle), cid: bundleCid };
    delete accepted.signature; // chữ ký nằm trong gói đã ghim, file trạng thái chỉ cần phần nối tiếp
    state.bundles.push(accepted);
    saveState(state);
    previous = accepted;
    log(
      `Đã kiểm và ghim gói số ${bundle.seq} (dòng #${bundle.fromEventId} tới #${bundle.lastEventId}): ${bundleCid}`,
    );
    if (bundle.v >= 2) {
      log(
        `  ${userSignatures.verified} chữ ký người làm đúng, ${userSignatures.unverifiable} dòng không kiểm được (chưa ký hoặc tài khoản đã xóa), ${fileResult.pinned} file mới được ghim.`,
      );
    }
  }
  return 'ok';
}

async function safeFollowOnce() {
  try {
    return await followOnce();
  } catch (error) {
    // Mất mạng, server hay node tắt: không phải gian lận, lượt sau thử lại
    console.error(`[follower] Lượt này lỗi, sẽ thử lại: ${error.cause?.code ?? ''} ${error.message}`);
    return 'error';
  }
}

if (runOnce) {
  const result = await safeFollowOnce();
  process.exit(result === 'ok' ? 0 : result === 'alert' ? 2 : 1);
}
log(`Theo dõi ${settings.serverUrl}, mỗi ${settings.intervalSeconds} giây một lượt. Ctrl+C để dừng.`);
await safeFollowOnce();
setInterval(safeFollowOnce, settings.intervalSeconds * 1000);
