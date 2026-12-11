// Test M07 GĐ7: chat mã hóa đầu-cuối và chống XSS (R09).
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chatSendSchema } from '@taskledger/shared';
import { newTaskKey, scanXss } from '../../src/crypto/index.js';
import { encryptChatMessage, decryptChatMessage } from '../../src/tasks/chatCrypto.js';

const TASK_ID = '0b7f6a4e-2c1d-4e8a-9f3b-5a6c7d8e9f01';
const OTHER_TASK_ID = '1c8f7b5e-3d2e-4f9a-8a4c-6b7d8e9fa012';
const ALICE = '11111111-1111-4111-8111-111111111111';
const MALLORY = '22222222-2222-4222-8222-222222222222';

// Server status giả để bật/tắt chế độ VULNERABLE và DEMO_MODE trong test
const serverStatusState = { securityMode: 'SECURE', demoMode: false };
vi.mock('../../src/serverStatus.jsx', () => ({ useServerStatus: () => serverStatusState }));
const { VulnerableMessage } = await import('../../src/components/VulnerableMessage.jsx');

describe('Mã hóa tin chat (AAD gắn taskId, senderId, ts, nonce)', () => {
  test('frame chat.send dựng từ tin đã mã hóa qua được schema dùng chung', async () => {
    const taskKey = await newTaskKey();
    const fields = await encryptChatMessage(taskKey, TASK_ID, ALICE, 'Xin chào');
    const frame = { v: 1, type: 'chat.send', taskId: TASK_ID, ...fields };
    expect(chatSendSchema.safeParse(frame).success).toBe(true);
    expect(JSON.stringify(frame)).not.toContain('Xin chào');
  });

  test('giải đúng khi server phát lại đúng người gửi; mạo danh hay bê sang phòng khác thì không giải được', async () => {
    const taskKey = await newTaskKey();
    const fields = await encryptChatMessage(taskKey, TASK_ID, ALICE, 'Họp lúc 9 giờ');
    const relayed = {
      taskId: TASK_ID,
      senderId: ALICE,
      ts: fields.ts,
      nonce: fields.nonce,
      ...fields.payload,
    };

    expect(await decryptChatMessage(taskKey, relayed)).toBe('Họp lúc 9 giờ');
    expect(await decryptChatMessage(taskKey, { ...relayed, senderId: MALLORY })).toBeNull();
    expect(await decryptChatMessage(taskKey, { ...relayed, taskId: OTHER_TASK_ID })).toBeNull();
    expect(await decryptChatMessage(taskKey, { ...relayed, ts: relayed.ts + 1 })).toBeNull();
  });
});

describe('VulnerableMessage (R09)', () => {
  const payload = '<img src=x onerror=alert(1)>';
  beforeEach(() => Object.assign(serverStatusState, { securityMode: 'SECURE', demoMode: false }));

  test.each([
    ['SECURE', false],
    ['SECURE', true],
    ['VULNERABLE', false], // bật VULNERABLE trên máy không phải demo: vẫn văn bản thuần
  ])('chế độ %s, DEMO_MODE=%s: hiện dạng văn bản (đã thoát HTML)', (securityMode, demoMode) => {
    Object.assign(serverStatusState, { securityMode, demoMode });
    const html = renderToStaticMarkup(createElement(VulnerableMessage, { text: payload }));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  test('chỉ khi VULNERABLE và DEMO_MODE mới chèn HTML (để trình diễn kịch bản XSS)', () => {
    Object.assign(serverStatusState, { securityMode: 'VULNERABLE', demoMode: true });
    expect(renderToStaticMarkup(createElement(VulnerableMessage, { text: payload }))).toContain('<img');
  });

  test('scanXss nhận ra mẫu nguy hiểm để gắn nhãn và báo Quản trị viên', () => {
    expect(scanXss(payload).isSuspicious).toBe(true);
    expect(scanXss('Gửi file báo cáo nhé').isSuspicious).toBe(false);
  });
});

describe('Nghiệm thu 2: dangerouslySetInnerHTML chỉ có trong VulnerableMessage', () => {
  test('grep toàn bộ client/src', () => {
    const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
    const listFiles = directory =>
      readdirSync(directory).flatMap(entry => {
        const fullPath = path.join(directory, entry);
        return statSync(fullPath).isDirectory() ? listFiles(fullPath) : [fullPath];
      });
    const filesUsingIt = listFiles(sourceRoot)
      .filter(filePath => /\.(jsx?|tsx?)$/.test(filePath))
      .filter(filePath => readFileSync(filePath, 'utf8').includes('dangerouslySetInnerHTML'))
      .map(filePath => path.relative(sourceRoot, filePath).replaceAll('\\', '/'));
    expect(filesUsingIt).toEqual(['components/VulnerableMessage.jsx']);
  });
});
