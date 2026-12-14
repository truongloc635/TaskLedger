// Handler vào và rời phòng chat (gói M08-R05). Luật "ai được vào" nằm ở application/chatService.js.
import { joinRoom, leaveRoom } from '../../../infra/realtime/rooms.js';
import { sendJson, sendError } from '../../../infra/realtime/connections.js';
import { chatService } from '../../../wiring.js';

/** room.join: chỉ người XEM ĐƯỢC nhiệm vụ mới vào được phòng (xem chatService.authorizeJoin). */
export async function handleRoomJoin(ctx, message, webSocket) {
  const decision = await chatService.authorizeJoin(ctx.userId, message.taskId);
  if (!decision.ok) return sendError(webSocket, decision.code, decision.message);

  joinRoom(decision.taskId, webSocket);
  const participants = await decision.loadParticipants();
  sendJson(webSocket, { type: 'room.joined', taskId: decision.taskId, members: participants });
}

/** room.leave: rời phòng, không còn nhận tin của nhiệm vụ đó. Chưa join mà rời thì cũng không sao. */
export function handleRoomLeave(_ctx, message, webSocket) {
  leaveRoom(message.taskId, webSocket);
}
