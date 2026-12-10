// Bảng handler theo loại tin (gói M08). Pipeline đã kiểm xong, handler nhận message ĐÃ HỢP LỆ.
// Chữ ký: (ctx, message, webSocket) => void, có thể async.
//
// GĐ3 mới có chat.send, và vẫn phát cho MỌI kết nối như GĐ1. GĐ4 thêm phòng (room.join, room.leave)
// và lưu tin vào database; GĐ5 thêm chat.history.
import { handleChatSend } from './chat.js';

export const messageHandlers = {
  'chat.send': handleChatSend,
};
