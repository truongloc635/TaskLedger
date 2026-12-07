// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TaskLedger - Nhật ký bất biến của nhiệm vụ mật
/// @notice Bản khung (gói M01). Gói M03 hiện thực các hàm đang revert NotImplemented
///         theo mục 8 tài liệu thiết kế và tài liệu gói việc M03.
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

    /// @notice T1: Lãnh đạo giao nhiệm vụ. TODO M03-R04, M03-R05.
    function createTask(
        bytes32 formHash,
        uint8 classification,
        address[] calldata members,
        address submitter,
        uint64 deadline
    ) external returns (uint256 taskId) {
        formHash; classification; members; submitter; deadline; taskId;
        revert NotImplemented();
    }

    /// @notice T2: Người nộp nhận nhiệm vụ. TODO M03.
    function accept(uint256 taskId) external {
        taskId;
        revert NotImplemented();
    }

    /// @notice T3: Thành viên báo không thực hiện được. TODO M03.
    function reportCannotDo(uint256 taskId, bytes32 reasonHash) external {
        taskId; reasonHash;
        revert NotImplemented();
    }

    /// @notice T4: Người nộp nộp kết quả. TODO M03.
    function submit(uint256 taskId, bytes32 submissionHash) external {
        taskId; submissionHash;
        revert NotImplemented();
    }

    /// @notice T5: Lãnh đạo yêu cầu làm lại. TODO M03.
    function requestRework(uint256 taskId, bytes32 reasonHash) external {
        taskId; reasonHash;
        revert NotImplemented();
    }

    /// @notice T6: Lãnh đạo ghi nhận hoàn thành. TODO M03.
    function complete(uint256 taskId, bytes32 chatDigest) external {
        taskId; chatDigest;
        revert NotImplemented();
    }

    /// @notice T7: Lãnh đạo hủy nhiệm vụ. TODO M03.
    function cancel(uint256 taskId, bytes32 chatDigest) external {
        taskId; chatDigest;
        revert NotImplemented();
    }
}
