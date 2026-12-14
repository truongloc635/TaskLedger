// Đổi dòng database (snake_case) sang dạng trả cho trình duyệt (camelCase).
//
// Tách riêng để chọn RÕ từng trường được phép đi ra ngoài: thêm cột mới vào bảng sau này cũng không
// tự động bị lộ ra API.

export function toTaskResponse(taskRow) {
  return {
    id: taskRow.id,
    leaderId: taskRow.leader_id,
    submitterId: taskRow.submitter_id,
    classification: taskRow.classification,
    encTitle: taskRow.enc_title, // bản mã, server không đọc được
    encDescription: taskRow.enc_description,
    formHash: taskRow.form_hash,
    deadline: taskRow.deadline,
    status: taskRow.status,
    hasFeedback: Boolean(taskRow.has_feedback),
    reworkCount: taskRow.rework_count,
    createdAt: taskRow.created_at,
    closedAt: taskRow.closed_at,
  };
}

/**
 * Bản TÓM TẮT cho Nhân viên khi nhiệm vụ đã kết thúc (BR-07): chỉ id, tiêu đề, trạng thái, ngày kết
 * thúc. Viết thành hàm riêng thay vì "xóa bớt trường" khỏi bản đầy đủ: liệt kê thứ ĐƯỢC đưa ra an toàn
 * hơn liệt kê thứ phải giấu, vì quên giấu một trường là lộ, còn quên đưa một trường thì chỉ thiếu.
 */
export function toClosedSummaryResponse(taskRow) {
  return {
    id: taskRow.id,
    encTitle: taskRow.enc_title,
    status: taskRow.status,
    closedAt: taskRow.closed_at,
  };
}

/** Một dòng của danh sách nhiệm vụ: không có mô tả (xem ở trang chi tiết). */
export function toTaskListItem(taskRow) {
  return {
    id: taskRow.id,
    encTitle: taskRow.enc_title,
    status: taskRow.status,
    classification: taskRow.classification,
    deadline: taskRow.deadline,
    hasFeedback: Boolean(taskRow.has_feedback),
    reworkCount: taskRow.rework_count,
    createdAt: taskRow.created_at,
    closedAt: taskRow.closed_at,
  };
}

export const toAttachmentResponse = attachmentRow => ({
  id: attachmentRow.id, // tải bằng GET /attachments/:id
  sha256: attachmentRow.sha256,
  sizeBytes: attachmentRow.size_bytes,
  encMeta: attachmentRow.enc_meta, // tên gốc, kiểu file, khóa file: vẫn là bản mã
});

export const toFeedbackResponse = feedbackRow => ({
  id: feedbackRow.id,
  userId: feedbackRow.user_id,
  encReason: feedbackRow.enc_reason, // bản mã bằng khóa nhiệm vụ
  reasonHash: feedbackRow.reason_hash,
  createdAt: feedbackRow.created_at,
});

export const toSubmissionResponse = ({ submissionRow, attachmentRows }) => ({
  id: submissionRow.id,
  version: submissionRow.version,
  encContent: submissionRow.enc_content, // bản mã ECIES, chỉ khóa bí mật của Lãnh đạo mở được
  submissionHash: submissionRow.content_hash, // đối chiếu được với nhật ký task_events (US-22)
  createdAt: submissionRow.created_at,
  attachments: attachmentRows.map(toAttachmentResponse),
});

/** Một dòng nhật ký hành động. Chỉ tên hành động, người làm, hash, thời điểm: không có nội dung mật. */
export const toTaskEventResponse = eventRow => ({
  id: Number(eventRow.id), // BIGINT: mysql2 có thể trả chuỗi, đổi về số cho dễ dùng
  action: eventRow.action,
  actorId: eventRow.actor_id,
  actorName: eventRow.actor_name, // null nếu tài khoản đã bị xóa
  dataHash: eventRow.data_hash,
  // GĐ6: chữ ký của người làm (null với dòng ghi trước GĐ6). Trả ra để bất kỳ ai cũng tự kiểm được.
  signature: eventRow.signature,
  signedAt: eventRow.signed_at,
  // GĐ7: khóa ký công khai của người làm, để tab "Kiểm tra toàn vẹn" tự kiểm chữ ký trên trình duyệt.
  actorSigningPublicKey: eventRow.actor_signing_public_key,
  // GĐ5: hai mắt xích của chuỗi hash. Người dùng có thể giữ lại entryHash làm bằng chứng.
  prevHash: eventRow.prev_hash,
  entryHash: eventRow.entry_hash,
  at: eventRow.created_at,
});
