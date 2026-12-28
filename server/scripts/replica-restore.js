// npm run replica:restore -- ... : DỰNG LẠI database từ các gói bản sao trên IPFS (A GĐ3 bản sao).
//
// Dùng khi máy chủ mất dữ liệu (bị xóa trắng, hỏng ổ, bị chiếm rồi phải dựng lại). Chạy trên máy chủ
// MỚI, database MỚI (đã tạo bảng bằng database/*.sql), sau khi node IPFS của máy chủ mới nối được tới
// node đang giữ gói (follower), hoặc trỏ --ipfs thẳng vào node của follower.
//
//   node server/scripts/replica-restore.js --state <replica-state.json của follower> [--admin admin] [--dry-run]
//   node server/scripts/replica-restore.js --head <CID gói mới nhất> [--ipfs http://127.0.0.1:5101] ...
//
//   --state    file trạng thái của follower: thứ tự các gói VÀ khóa server đã ghi nhớ (kiểm được chữ
//              ký server). Nên dùng cách này.
//   --head     chỉ có CID gói mới nhất: lần ngược theo prevCid. Không kiểm được chữ ký server.
//   --ipfs     HTTP API của node IPFS để đọc gói (mặc định REPLICA_IPFS_API_URL).
//   --admin    tên đăng nhập của một Quản trị viên được khôi phục: đặt mật khẩu bằng SEED_ADMIN_PASSWORD
//              trong .env (phải đổi ở lần đăng nhập đầu), để có người đăng nhập cấp mật khẩu cho người khác.
//   --dry-run  kiểm và báo sẽ ghi gì, KHÔNG ghi gì cả.
//
// Thứ tự, và vì sao:
//   1. Đọc mọi gói, KIỂM HẾT trước khi ghi bất cứ thứ gì (verifyReplicaSequence: chuỗi hash, chữ ký
//      server, nối tiếp, chữ ký người làm, khóa ký từng người). Một gói sai là dừng.
//   2. Database đích phải TRỐNG nhật ký: không trộn lịch sử khôi phục với lịch sử khác.
//   3. File đính kèm: kéo từng file theo CID, so SHA-256, ghi vào thư mục upload.
//   4. identity: tài khoản (phần công khai) và khóa đã thôi dùng. Không có mật khẩu và 2FA trong bản
//      sao (cố ý), nên mỗi tài khoản nhận một mật khẩu ngẫu nhiên KHÔNG AI BIẾT; Quản trị viên cấp mật
//      khẩu tạm cho từng người, người dùng thiết lập lại 2FA. Khóa bí mật vẫn nằm trên thiết bị của họ.
//   5. task: nhật ký (giữ nguyên id, hash), đầu chuỗi, nhiệm vụ và các bảng con, sổ gói replica_bundles
//      (để gói tiếp theo nối vào đúng gói follower đang giữ), trong MỘT transaction.
//   6. Kiểm lại cả chuỗi nhật ký vừa ghi (GĐ5).
//
// Không khôi phục: chat (cố ý xóa khi nhiệm vụ kết thúc), nhật ký truy cập, phiên đăng nhập, mốc neo
// trên chain (ledger tự triển khai contract mới), khóa ký của server (xem docs/07 mục 11).
//
// Câu SQL viết sẵn với danh sách cột CỐ ĐỊNH cho từng bảng: cột lạ trong gói bị bỏ qua, không bao giờ
// dựng tên cột từ dữ liệu.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({
  options: {
    state: { type: 'string' },
    head: { type: 'string' },
    ipfs: { type: 'string' },
    admin: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
// Đặt TRƯỚC khi nạp config (config đọc biến môi trường lúc import)
if (options.ipfs) process.env.REPLICA_IPFS_API_URL = options.ipfs;

const { verifyReplicaSequence, mergeReplicaBundles, ZERO_HASH } = await import('@taskledger/shared');
const { config } = await import('../src/platform/config.js');
const { catBytes } = await import('../src/task/infra/ipfs/ipfsClient.js');
const taskDb = await import('../src/task/infra/mysql/db.js');
const identityDb = await import('../src/identity/infra/mysql/db.js');
const { verifyTaskEventLog, readChainHeadSnapshot } =
  await import('../src/task/infra/mysql/taskEventRepository.js');
const { hashPassword } = await import('../src/identity/infra/security/passwordHasher.js');

const sha256Of = bytes => '0x' + createHash('sha256').update(bytes).digest('hex');
const toDate = value => (value === null || value === undefined ? null : new Date(value));
const toJson = value => (value === null || value === undefined ? null : JSON.stringify(value));
const log = message => console.log(message);

class RestoreError extends Error {}

// ---------- 1. đọc và kiểm các gói ----------

async function fetchBundle(cid) {
  const bytes = await catBytes(cid);
  return { cid, bytes, bundle: JSON.parse(new TextDecoder().decode(bytes)) };
}

/** Các gói theo thứ tự (gói số 1 trước) và khóa server để kiểm chữ ký (nếu biết). */
async function loadBundles() {
  if (options.state) {
    const state = JSON.parse(readFileSync(options.state, 'utf8'));
    if (state.alert) {
      log(
        `Chú ý: follower đang có cảnh báo ${state.alert.reason}. Chỉ khôi phục các gói nó đã nhận TRƯỚC đó.`,
      );
    }
    const items = [];
    for (const { cid } of state.bundles) items.push(await fetchBundle(cid));
    return { items, serverPublicKey: state.serverKey?.publicKey ?? null };
  }
  if (options.head) {
    const items = [];
    let cid = options.head;
    while (cid) {
      const item = await fetchBundle(cid);
      items.unshift(item);
      cid = item.bundle.prevCid;
    }
    return { items, serverPublicKey: null };
  }
  throw new RestoreError('Cần --state <file trạng thái của follower> hoặc --head <CID gói mới nhất>.');
}

// ---------- 2. database đích ----------

async function checkTargetIsEmpty() {
  const [[{ eventCount }]] = await taskDb.pool.query('SELECT COUNT(*) AS eventCount FROM task_events');
  const [[{ bundleCount }]] = await taskDb.pool.query('SELECT COUNT(*) AS bundleCount FROM replica_bundles');
  const [[{ taskCount }]] = await taskDb.pool.query('SELECT COUNT(*) AS taskCount FROM tasks');
  if (eventCount + bundleCount + taskCount > 0) {
    throw new RestoreError(
      `Database đích đã có dữ liệu (${eventCount} dòng nhật ký, ${taskCount} nhiệm vụ, ${bundleCount} gói). ` +
        'Chỉ khôi phục vào database MỚI để không trộn hai lịch sử.',
    );
  }
}

/**
 * Tài khoản đã có sẵn trong database đích (ví dụ dữ liệu mẫu, hay admin vừa tạo): trùng cả id lẫn tên
 * đăng nhập thì giữ bản đang có; trùng một trong hai là hai người khác nhau, dừng lại.
 * @returns {Promise<Set<string>>} id các tài khoản sẽ bỏ qua
 */
async function findExistingUsers(users) {
  if (users.length === 0) return new Set();
  const [rows] = await identityDb.pool.query(
    'SELECT id, username FROM users WHERE id IN (?) OR username IN (?)',
    [users.map(user => user.id), users.map(user => user.username)],
  );
  const skip = new Set();
  for (const row of rows) {
    const restored = users.find(user => user.id === row.id || user.username === row.username);
    if (restored.id !== row.id || restored.username !== row.username) {
      throw new RestoreError(
        `Tài khoản ${row.username} (${row.id}) trong database đích trùng với ${restored.username} (${restored.id}) trong bản sao.`,
      );
    }
    skip.add(row.id);
  }
  return skip;
}

// ---------- 3. file đính kèm ----------

/** Kéo file theo CID về thư mục upload, đúng tên storage_key cũ. */
async function restoreFiles(merged) {
  const storageKeyById = new Map(
    merged.tasks
      .flatMap(snapshot => snapshot.attachments)
      .map(attachment => [attachment.id, attachment.storage_key]),
  );
  let restored = 0;
  const unavailable = [];
  await mkdir(config.uploadDir, { recursive: true });
  for (const file of merged.files) {
    if (file.status !== 'OK') {
      unavailable.push(file);
      continue;
    }
    const storageKey = storageKeyById.get(file.attachmentId);
    if (!/^[0-9a-f]{64}$/.test(storageKey ?? ''))
      throw new RestoreError(`File ${file.attachmentId}: storage_key lạ.`);
    const bytes = await catBytes(file.cid);
    if (sha256Of(bytes) !== file.sha256.toLowerCase()) {
      throw new RestoreError(`File ${file.attachmentId}: nội dung kéo về không khớp SHA-256.`);
    }
    const target = path.join(config.uploadDir, storageKey);
    try {
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      // Chạy lại sau khi lần trước dừng giữa chừng: file đã có và đúng nội dung thì giữ nguyên
      if (error.code !== 'EEXIST' || sha256Of(await readFile(target)) !== file.sha256.toLowerCase())
        throw error;
    }
    restored++;
  }
  return { restored, unavailable };
}

// ---------- 4. identity ----------

const INSERT_USER =
  'INSERT INTO users (id, username, display_name, password_hash, must_change_password, role, clearance, status, public_key, signing_public_key, created_at) VALUES (?, ?, ?, ?, TRUE, ?, ?, ?, ?, ?, ?)';
const INSERT_RETIRED_KEY =
  'INSERT IGNORE INTO retired_user_keys (id, user_id, public_key, signing_public_key, retired_at, retired_by) VALUES (?, ?, ?, ?, ?, ?)';

async function writeIdentity(merged, skipUserIds) {
  // Một mật khẩu ngẫu nhiên không ai biết, băm Argon2id như mật khẩu thật: không đăng nhập được cho
  // tới khi Quản trị viên cấp mật khẩu tạm.
  const unusableHash = await hashPassword(randomBytes(32).toString('base64'));
  let adminHash = null;
  if (options.admin) {
    const adminUser = merged.users.find(user => user.username === options.admin && user.role === 'ADMIN');
    if (!adminUser) throw new RestoreError(`Không có Quản trị viên tên ${options.admin} trong bản sao.`);
    if (skipUserIds.has(adminUser.id)) {
      log(`${options.admin} đã có sẵn trong database đích: giữ nguyên mật khẩu đang có.`);
    } else {
      if ((process.env.SEED_ADMIN_PASSWORD ?? '').length < 12) {
        throw new RestoreError('--admin cần SEED_ADMIN_PASSWORD (ít nhất 12 ký tự) trong .env.');
      }
      adminHash = await hashPassword(process.env.SEED_ADMIN_PASSWORD);
    }
  }

  return identityDb.withTransaction(async connection => {
    let inserted = 0;
    for (const user of merged.users) {
      if (skipUserIds.has(user.id)) continue;
      await connection.execute(INSERT_USER, [
        user.id,
        user.username,
        user.display_name,
        user.username === options.admin && adminHash ? adminHash : unusableHash,
        user.role,
        user.clearance,
        user.status,
        toJson(user.public_key),
        toJson(user.signing_public_key),
        toDate(user.created_at),
      ]);
      inserted++;
    }
    for (const retiredKey of merged.retiredKeys) {
      await connection.execute(INSERT_RETIRED_KEY, [
        retiredKey.id,
        retiredKey.user_id,
        toJson(retiredKey.public_key),
        toJson(retiredKey.signing_public_key),
        toDate(retiredKey.retired_at),
        retiredKey.retired_by,
      ]);
    }
    return inserted;
  });
}

// ---------- 5. task ----------

const INSERT_EVENT =
  'INSERT INTO task_events (id, task_id, action, actor_id, data_hash, signature, signed_at, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const INSERT_TASK =
  'INSERT INTO tasks (id, leader_id, submitter_id, classification, enc_title, enc_description, form_hash, leader_key_wrap, deadline, status, has_feedback, rework_count, enc_cancel_reason, chat_digest, chat_count, overdue_notified, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const INSERT_MEMBER = 'INSERT INTO task_members (task_id, user_id, key_wrap, created_at) VALUES (?, ?, ?, ?)';
const INSERT_FEEDBACK =
  'INSERT INTO task_feedbacks (id, task_id, user_id, enc_reason, reason_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)';
const INSERT_SUBMISSION =
  'INSERT INTO submissions (id, task_id, version, submitter_id, enc_content, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)';
const INSERT_ATTACHMENT =
  'INSERT INTO attachments (id, owner_id, task_id, submission_id, purpose, storage_key, enc_meta, size_bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const INSERT_BUNDLE_RECORD =
  'INSERT INTO replica_bundles (seq, cid, from_event_id, last_event_id, event_count, last_entry_hash, bundle_sha256, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';

async function writeTaskData(merged, items) {
  return taskDb.withTransaction(async connection => {
    for (const event of merged.events) {
      await connection.execute(INSERT_EVENT, [
        event.id,
        event.taskId,
        event.action,
        event.actorId,
        event.dataHash,
        event.signature,
        toDate(event.signedAt),
        event.prevHash,
        event.entryHash,
        toDate(event.createdAt),
      ]);
    }
    const lastEvent = merged.events.at(-1);
    await connection.execute(
      'UPDATE task_event_chain_head SET last_event_id = ?, last_entry_hash = ? WHERE id = 1',
      [lastEvent?.id ?? 0, lastEvent?.entryHash ?? ZERO_HASH],
    );

    // Thứ tự theo khóa ngoại: nhiệm vụ -> thành viên, phản hồi, bài nộp -> file (file trỏ vào bài nộp)
    for (const { task } of merged.tasks) {
      await connection.execute(INSERT_TASK, [
        task.id,
        task.leader_id,
        task.submitter_id,
        task.classification,
        toJson(task.enc_title),
        toJson(task.enc_description),
        task.form_hash,
        toJson(task.leader_key_wrap),
        toDate(task.deadline),
        task.status,
        task.has_feedback,
        task.rework_count,
        toJson(task.enc_cancel_reason),
        task.chat_digest,
        task.chat_count,
        task.overdue_notified,
        toDate(task.created_at),
        toDate(task.updated_at),
        toDate(task.closed_at),
      ]);
    }
    for (const snapshot of merged.tasks) {
      for (const member of snapshot.members) {
        await connection.execute(INSERT_MEMBER, [
          member.task_id,
          member.user_id,
          toJson(member.key_wrap),
          toDate(member.created_at),
        ]);
      }
      for (const feedback of snapshot.feedbacks) {
        await connection.execute(INSERT_FEEDBACK, [
          feedback.id,
          feedback.task_id,
          feedback.user_id,
          toJson(feedback.enc_reason),
          feedback.reason_hash,
          toDate(feedback.created_at),
        ]);
      }
      for (const submission of snapshot.submissions) {
        await connection.execute(INSERT_SUBMISSION, [
          submission.id,
          submission.task_id,
          submission.version,
          submission.submitter_id,
          toJson(submission.enc_content),
          submission.content_hash,
          toDate(submission.created_at),
        ]);
      }
    }
    for (const snapshot of merged.tasks) {
      for (const attachment of snapshot.attachments) {
        await connection.execute(INSERT_ATTACHMENT, [
          attachment.id,
          attachment.owner_id,
          attachment.task_id,
          attachment.submission_id,
          attachment.purpose,
          attachment.storage_key,
          toJson(attachment.enc_meta),
          attachment.size_bytes,
          attachment.sha256,
          toDate(attachment.created_at),
        ]);
      }
    }

    // Sổ gói: y như trên máy chủ cũ, để gói tiếp theo là gói số (cuối + 1), nối vào đúng gói follower
    // đang giữ. bundle_sha256 tính lại từ đúng các byte đọc từ IPFS.
    for (const { cid, bytes, bundle } of items) {
      await connection.execute(INSERT_BUNDLE_RECORD, [
        bundle.seq,
        cid,
        bundle.fromEventId,
        bundle.lastEventId,
        bundle.eventCount,
        bundle.lastEntryHash,
        sha256Of(bytes),
        bytes.length,
        toDate(bundle.createdAt),
      ]);
    }
  });
}

// ---------- chạy ----------

async function main() {
  log(`Đọc gói từ IPFS tại ${config.replica.ipfsApiUrl} ...`);
  const { items, serverPublicKey } = await loadBundles();
  if (items.length === 0) throw new RestoreError('Không có gói nào để khôi phục.');

  const verification = await verifyReplicaSequence(items, { serverPublicKey });
  if (!verification.ok) {
    console.error(
      `DỪNG: gói số ${verification.seq} (${verification.cid}) không đạt: ${verification.reason} ${verification.message}`,
    );
    return 2;
  }
  const merged = mergeReplicaBundles(items);
  log(
    `Đã kiểm ${verification.bundleCount} gói: ${merged.events.length} dòng nhật ký, ${merged.tasks.length} nhiệm vụ, ` +
      `${merged.users.length} tài khoản, ${merged.files.length} file. Chữ ký người làm: ${verification.verifiedSignatures} đúng, ` +
      `${verification.unverifiableSignatures} không kiểm được.`,
  );
  if (!verification.serverSignatureChecked) {
    log('Chú ý: không có khóa server đã ghi nhớ (dùng --head), chưa kiểm chữ ký server trên các gói.');
  }

  await checkTargetIsEmpty();
  const skipUserIds = await findExistingUsers(merged.users);
  if (options['dry-run']) {
    log(
      `--dry-run: sẽ ghi ${merged.users.length - skipUserIds.size} tài khoản (bỏ qua ${skipUserIds.size} đã có), không ghi gì.`,
    );
    return 0;
  }

  const files = await restoreFiles(merged);
  log(
    `File: ${files.restored} file đã ghi vào ${config.uploadDir}, ${files.unavailable.length} file không có bản sao.`,
  );
  const insertedUsers = await writeIdentity(merged, skipUserIds);
  log(`Tài khoản: ${insertedUsers} đã ghi, ${skipUserIds.size} đã có sẵn (giữ nguyên).`);
  await writeTaskData(merged, items);

  const chain = await verifyTaskEventLog();
  const head = await readChainHeadSnapshot();
  if (!chain.ok || head.lastEntryHash !== items.at(-1).bundle.lastEntryHash) {
    console.error('LỖI: chuỗi nhật ký sau khi ghi không khớp bản sao.', chain);
    return 1;
  }
  log(`Xong: chuỗi nhật ký liền mạch, ${head.eventCount} dòng, tới dòng #${head.lastEventId}.`);
  log('Việc tiếp theo:');
  log(
    options.admin
      ? `  - Đăng nhập ${options.admin} bằng SEED_ADMIN_PASSWORD, đổi mật khẩu, bật lại 2FA.`
      : '  - Chưa có ai đăng nhập được: chạy lại với --admin <tên> hoặc npm run seed:admin.',
  );
  log('  - Cấp mật khẩu tạm cho từng người (trang Tài khoản); mỗi người thiết lập lại 2FA.');
  log('  - Khóa ký server mới khác khóa cũ: báo follower xóa "serverKey" trong file trạng thái sau khi');
  log('    xác nhận mã khóa mới (GET /api/v1/server-key), nếu không follower sẽ báo BAD_SIGNATURE.');
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof RestoreError ? `DỪNG: ${error.message}` : error);
  process.exitCode = 1;
} finally {
  await taskDb.pool.end();
  await identityDb.pool.end();
}
