// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TaskLedger - Nhật ký bất biến của nhiệm vụ mật
/// @notice Contract giữ vòng đời nhiệm vụ T1 đến T7 (mục 3, mục 8 tài liệu thiết kế).
///         Chỉ lưu hash và địa chỉ ví, không bao giờ lưu nội dung mật.
///         Contract tự kiểm vai trò, cấp mật và trạng thái, nên kể cả server bị chiếm quyền
///         cũng không giả được lịch sử (BR-09).
///         GĐ1 bản thô: mới có T1, T2, T4, T6; T3, T5, T7 còn revert NotImplemented.
/// @dev Không đổi thứ tự enum: shared/src/constants.js dựa vào thứ tự này.
contract TaskLedger {
    enum Role { None, Leader, Staff }
    enum Status { None, Assigned, InProgress, Submitted, Completed, Cancelled }
    enum Action { Create, Accept, Feedback, Submit, Rework, Complete, Cancel }

    struct Task {
        address leader;
        address submitter;
        uint8 classification; // 1 Mật, 2 Tối mật, 3 Tuyệt mật
        Status status;
        uint64 deadline;
        uint32 reworkCount;
        bytes32 formHash;
        bytes32 lastSubmissionHash;
    }

    address public immutable registrar;
    uint256 public nextTaskId = 1;
    mapping(address => Role) public roleOf;
    mapping(address => uint8) public clearanceOf;
    mapping(uint256 => Task) public tasks;
    mapping(uint256 => mapping(address => bool)) public isMember;

    event MemberSet(address indexed wallet, Role role, uint8 clearance);
    event TaskEvent(uint256 indexed taskId, Action action, address indexed actor, bytes32 dataHash, uint64 at);

    error NotImplemented();
    error NotRegistrar();
    error NotLeader();
    error NotSubmitter();
    error NotMember();
    error BadStatus();
    error ClearanceTooLow();
    error BadMembers();
    error BadDeadline();
    error BadClearance();

    modifier onlyRegistrar() {
        if (msg.sender != registrar) revert NotRegistrar();
        _;
    }

    constructor() {
        registrar = msg.sender;
    }

    /// @notice Đăng ký hoặc thu hồi (role = None) một ví. Chỉ registrar (server) gọi.
    function setMember(address wallet, Role role, uint8 clearance) external onlyRegistrar {
        if (role != Role.None && (clearance < 1 || clearance > 3)) revert BadClearance();
        roleOf[wallet] = role;
        clearanceOf[wallet] = role == Role.None ? 0 : clearance;
        emit MemberSet(wallet, role, clearanceOf[wallet]);
    }

    /// @notice T1: Lãnh đạo giao nhiệm vụ.
    /// @dev GĐ1 bản thô: CHƯA kiểm vai trò, cấp mật, danh sách thành viên, hạn chót.
    ///      Ai cũng tạo được nhiệm vụ, kể cả ví chưa đăng ký. GĐ2 sẽ chặn (M03-R04).
    function createTask(
        bytes32 formHash,
        uint8 classification,
        address[] calldata members,
        address submitter,
        uint64 deadline
    ) external returns (uint256 taskId) {
        // Lấy số thứ tự rồi mới tăng: nhiệm vụ đầu tiên có id 1 (M03-R02).
        // Id 0 để dành nghĩa "không có": tasks[0].status luôn là None, nên server và
        // trình duyệt không bao giờ nhầm một id chưa gán với một nhiệm vụ thật.
        taskId = nextTaskId;
        nextTaskId = taskId + 1;

        // Ghi thẳng vào storage (không tạo bản sao trong memory rồi gán lại)
        // vì struct có 8 trường, ghi từng trường rẻ gas hơn và dễ đọc hơn.
        Task storage newTask = tasks[taskId];
        newTask.leader = msg.sender;
        newTask.submitter = submitter;
        newTask.classification = classification;
        newTask.status = Status.Assigned;
        newTask.deadline = deadline;
        newTask.formHash = formHash;

        // Lưu danh sách thành viên dạng mapping chứ không phải mảng: các hàm sau chỉ cần hỏi
        // "ví này có phải thành viên không", mapping trả lời ngay, mảng phải duyệt từng phần tử.
        for (uint256 memberIndex = 0; memberIndex < members.length; memberIndex++) {
            isMember[taskId][members[memberIndex]] = true;
        }

        // Chain chỉ giữ hash của form giao, không giữ nội dung. Sau này ai cũng tự tính lại
        // hash từ bản mã để kiểm tra form có bị sửa không (US-22).
        emit TaskEvent(taskId, Action.Create, msg.sender, formHash, uint64(block.timestamp));
    }

    /// @notice T2: Người nộp nhận nhiệm vụ (Assigned -> InProgress).
    function accept(uint256 taskId) external {
        Task storage task = tasks[taskId];
        // Chỉ người nộp được nhận, vì người nộp là người chịu trách nhiệm nộp kết quả.
        // Thành viên khác chỉ hỗ trợ qua chat.
        if (msg.sender != task.submitter) revert NotSubmitter();
        // Kiểm trạng thái để không ai "nhận lại" một nhiệm vụ đang làm hay đã xong.
        if (task.status != Status.Assigned) revert BadStatus();

        task.status = Status.InProgress;
        // Hành động nhận không kèm dữ liệu nào nên dataHash là 0 (mục 8).
        emit TaskEvent(taskId, Action.Accept, msg.sender, bytes32(0), uint64(block.timestamp));
    }

    /// @notice T3: Thành viên báo không thực hiện được. TODO M03.
    function reportCannotDo(uint256 taskId, bytes32 reasonHash) external {
        taskId; reasonHash;
        revert NotImplemented();
    }

    /// @notice T4: Người nộp nộp kết quả (InProgress -> Submitted).
    function submit(uint256 taskId, bytes32 submissionHash) external {
        Task storage task = tasks[taskId];
        if (msg.sender != task.submitter) revert NotSubmitter();
        // Chỉ nộp khi đang làm: chưa nhận thì chưa được nộp, đã nộp thì phải chờ Lãnh đạo xem.
        if (task.status != Status.InProgress) revert BadStatus();

        task.status = Status.Submitted;
        // Lưu hash bài nộp mới nhất để trình duyệt đọc thẳng từ chain mà so với bản mã
        // server đưa ra. Các phiên bản cũ vẫn còn trong lịch sử sự kiện Submit (BR-05).
        task.lastSubmissionHash = submissionHash;
        emit TaskEvent(taskId, Action.Submit, msg.sender, submissionHash, uint64(block.timestamp));
    }

    /// @notice T5: Lãnh đạo yêu cầu làm lại. TODO M03.
    function requestRework(uint256 taskId, bytes32 reasonHash) external {
        taskId; reasonHash;
        revert NotImplemented();
    }

    /// @notice T6: Lãnh đạo ghi nhận hoàn thành (Submitted -> Completed).
    function complete(uint256 taskId, bytes32 chatDigest) external {
        Task storage task = tasks[taskId];
        // So với leader của CHÍNH nhiệm vụ này, không chỉ "có vai trò Leader": nếu không thì
        // Lãnh đạo khác cũng đóng được nhiệm vụ không phải của mình.
        if (msg.sender != task.leader) revert NotLeader();
        // Chỉ hoàn thành khi đã có bài nộp để duyệt.
        if (task.status != Status.Submitted) revert BadStatus();

        task.status = Status.Completed;
        // Server xóa chat sau bước này (BR-06), nên dấu vân tay chat ghi ở đây là bằng chứng
        // duy nhất còn lại rằng cuộc trao đổi từng có và chưa bị sửa.
        emit TaskEvent(taskId, Action.Complete, msg.sender, chatDigest, uint64(block.timestamp));
    }

    /// @notice T7: Lãnh đạo hủy nhiệm vụ. TODO M03.
    function cancel(uint256 taskId, bytes32 chatDigest) external {
        taskId; chatDigest;
        revert NotImplemented();
    }
}
