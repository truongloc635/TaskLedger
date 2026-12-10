// Bảng handler theo loại tin (gói M08). Pipeline đã kiểm xong, handler nhận message ĐÃ HỢP LỆ.
// Chữ ký: (ctx, message, webSocket) => void, có thể async.
//
// chat.typing và security.report thuộc phần M09 (giới hạn tần suất, ghi sự kiện an ninh), M08 chưa
// xử lý: server trả lỗi UNSUPPORTED.
import { handleChatSend } from './chat.js';
import { handleRoomJoin, handleRoomLeave } from './room.js';
import { handleChatHistory } from './history.js';

export const messageHandlers = {
  'room.join': handleRoomJoin,
  'room.leave': handleRoomLeave,
  'chat.send': handleChatSend,
  'chat.history': handleChatHistory,
};
