// Truy vấn bảng chain_events: sổ ghi mọi sự kiện blockchain ĐÃ ÁP DỤNG vào database (M05-R09).
//
// Khóa chính của bảng là tx_hash (mã giao dịch). Đây là "giấy biên nhận" giúp applyChainEvent chạy
// IDEMPOTENT, nghĩa là nhận cùng một sự kiện bao nhiêu lần thì kết quả cũng như nhận một lần:
// một giao dịch đã có biên nhận thì không áp dụng lại nữa. Vì sao cần: cùng một sự kiện có thể tới
// HAI lần, một lần qua confirm-tx (trình duyệt báo) và một lần qua listener (M04 nghe từ node).
// Không chặn thì "làm lại" bị cộng 2 lần, chat bị xóa 2 lần...
export async function chainEventExists(connection, txHash) {
  const [eventRows] = await connection.execute('SELECT tx_hash FROM chain_events WHERE tx_hash = ?', [
    txHash,
  ]);
  return eventRows.length > 0;
}

export async function insertChainEvent(
  connection,
  { txHash, taskId, action, actorWallet, dataHash, blockNumber, blockTime },
) {
  await connection.execute(
    'INSERT INTO chain_events (tx_hash, task_id, action, actor_wallet, data_hash, block_number, block_time) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [txHash, taskId, action, actorWallet.toLowerCase(), dataHash, blockNumber, blockTime],
  );
}
