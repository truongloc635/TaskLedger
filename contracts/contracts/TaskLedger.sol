// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TaskLedger - Nhật ký bất biến của nhiệm vụ mật
/// @notice Contract giữ vòng đời nhiệm vụ T1 đến T7 (mục 3, mục 8 tài liệu thiết kế).
///         Chỉ lưu hash và địa chỉ ví, không bao giờ lưu nội dung mật.
///         Contract tự kiểm vai trò, cấp mật và trạng thái, nên kể cả server bị chiếm quyền
///         cũng không giả được lịch sử (BR-09).
///         Đủ T1 đến T7. Mỗi hàm đổi trạng thái phát đúng một TaskEvent (M03-R05).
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

    /// @dev BR-01: tối đa 10 Nhân viên mỗi nhiệm vụ. Để private: hằng số không tốn storage,
    ///      và không sinh thêm hàm getter làm ABI khác với mục 8.
    uint256 private constant MAX_MEMBERS = 10;

    /// @notice Ví deploy contract, tức ví của server (tài khoản Hardhat số 0). Ví duy nhất được
    ///         đăng ký và thu hồi ví người dùng.
    /// @dev immutable: gán một lần trong constructor rồi không đổi được, nên không ai chiếm được
    ///      quyền registrar sau khi deploy. Rẻ gas hơn biến thường vì nằm thẳng trong bytecode.
    address public immutable registrar;

    /// @notice Id sẽ cấp cho nhiệm vụ tạo tiếp theo. Bắt đầu từ 1; id 0 nghĩa là "không có".
    uint256 public nextTaskId = 1;

    /// @notice Vai trò hiện tại của một ví. None nghĩa là chưa đăng ký hoặc đã bị thu hồi.
    mapping(address => Role) public roleOf;

    /// @notice Cấp mật hiện tại của một ví: 1 Mật, 2 Tối mật, 3 Tuyệt mật; 0 nếu role là None.
    mapping(address => uint8) public clearanceOf;

    /// @notice Thông tin nhiệm vụ theo id. Trình duyệt đọc formHash, lastSubmissionHash ở đây để
    ///         tự xác minh toàn vẹn mà không cần tin server (US-22).
    mapping(uint256 => Task) public tasks;

    /// @notice isMember[taskId][ví] = true nếu ví là thành viên của nhiệm vụ. Cố định từ lúc giao (BR-02).
    mapping(uint256 => mapping(address => bool)) public isMember;

    /// @notice Phát khi registrar đăng ký, đổi hoặc thu hồi một ví.
    /// @param wallet Ví được đổi.
    /// @param role Vai trò mới.
    /// @param clearance Cấp mật mới (0 khi thu hồi).
    event MemberSet(address indexed wallet, Role role, uint8 clearance);

    /// @notice Phát đúng một lần cho mỗi chuyển trạng thái T1 đến T7. Server (M04) nghe sự kiện
    ///         này để cập nhật database.
    /// @param taskId Id nhiệm vụ.
    /// @param action Hành động đã xảy ra.
    /// @param actor Ví thực hiện hành động.
    /// @param dataHash formHash, 0, reasonHash, submissionHash, reasonHash, chatDigest, chatDigest
    ///        theo thứ tự Create, Accept, Feedback, Submit, Rework, Complete, Cancel.
    /// @param at Thời gian của block chứa giao dịch (giây, Unix time).
    event TaskEvent(uint256 indexed taskId, Action action, address indexed actor, bytes32 dataHash, uint64 at);

    // Custom error thay cho chuỗi revert: rẻ gas hơn (4 byte thay vì cả chuỗi) và có tên cố định,
    // nên client (M07) dịch được sang thông báo tiếng Việt mà không phải so chuỗi.

    /// @notice Người gọi không phải registrar.
    error NotRegistrar();
    /// @notice Người gọi không phải Lãnh đạo (của nhiệm vụ này), hoặc ví đã bị thu hồi.
    error NotLeader();
    /// @notice Người gọi không phải Người nộp của nhiệm vụ, hoặc không còn là Nhân viên.
    error NotSubmitter();
    /// @notice Người gọi không phải thành viên của nhiệm vụ, hoặc không còn là Nhân viên.
    error NotMember();
    /// @notice Hành động không hợp lệ ở trạng thái hiện tại của nhiệm vụ.
    error BadStatus();
    /// @notice Cấp mật không đủ cho nhiệm vụ.
    error ClearanceTooLow();
    /// @notice Danh sách thành viên sai: rỗng, quá 10, trùng, không phải Nhân viên, hoặc thiếu Người nộp.
    error BadMembers();
    /// @notice Hạn chót không ở tương lai.
    error BadDeadline();
    /// @notice Cấp mật hoặc mức mật ngoài khoảng 1 đến 3.
    error BadClearance();

    /// @dev Chặn mọi ví không phải registrar. Viết thành modifier để đọc tên hàm là biết ai gọi được.
    modifier onlyRegistrar() {
        if (msg.sender != registrar) revert NotRegistrar();
        _;
    }

    /// @notice Ví deploy trở thành registrar (M03-R02).
    constructor() {
        registrar = msg.sender;
    }

    /// @notice Đăng ký, đổi hoặc thu hồi (role = None) một ví. Chỉ registrar (server) gọi, khi người
    ///         dùng liên kết ví hoặc Quản trị viên đổi vai trò, cấp mật.
    /// @param wallet Ví cần đăng ký.
    /// @param role Vai trò mới; None nghĩa là thu hồi (M03-R06).
    /// @param clearance Cấp mật 1 đến 3; bỏ qua (ghi 0) khi thu hồi.
    function setMember(address wallet, Role role, uint8 clearance) external onlyRegistrar {
        if (role != Role.None && (clearance < 1 || clearance > 3)) revert BadClearance();
        roleOf[wallet] = role;
        // Thu hồi thì cấp mật về 0, để mọi phép so "cấp mật >= mức mật" sau đó đều sai.
        clearanceOf[wallet] = role == Role.None ? 0 : clearance;
        emit MemberSet(wallet, role, clearanceOf[wallet]);
    }

    /// @notice T1: Lãnh đạo giao nhiệm vụ.
    /// @param formHash Hash form giao do server tính (mục 8, "Cách tính hash").
    /// @param classification Mức mật 1 đến 3.
    /// @param members 1 đến 10 ví Nhân viên, không trùng.
    /// @param submitter Người nộp, phải nằm trong members.
    /// @param deadline Hạn chót (giây, Unix time), phải ở tương lai.
    /// @return taskId Id của nhiệm vụ vừa tạo.
    /// @dev Kiểm đủ bảng "Quy tắc contract phải kiểm tra" ở mục 8 (M03-R04). Server (M05) cũng
    ///      kiểm các điều này, nhưng contract vẫn phải tự kiểm: người dùng có thể gọi contract
    ///      thẳng bằng ví của mình, bỏ qua server; và server bị chiếm quyền cũng không được phép
    ///      tạo nhiệm vụ trái quy tắc (BR-09).
    function createTask(
        bytes32 formHash,
        uint8 classification,
        address[] calldata members,
        address submitter,
        uint64 deadline
    ) external returns (uint256 taskId) {
        // Kiểm các điều kiện rẻ trước (chỉ đọc vài ô nhớ), vòng lặp thành viên để sau cùng:
        // giao dịch sai sẽ revert sớm, người gọi tốn ít gas hơn.

        // Chỉ Lãnh đạo được giao việc. Ví bị thu hồi có role None nên cũng bị chặn ở đây (M03-R06).
        if (roleOf[msg.sender] != Role.Leader) revert NotLeader();

        // Cấp mật chỉ có 1, 2, 3. Thiếu dòng này thì classification = 0 lọt qua mọi phép so
        // "clearance >= classification" bên dưới, thành nhiệm vụ "không mật" ai cũng nhận được.
        if (classification < 1 || classification > 3) revert BadClearance();

        // Lãnh đạo không được giao nhiệm vụ mật hơn mức mình được biết.
        if (classification > clearanceOf[msg.sender]) revert ClearanceTooLow();

        // Hạn chót phải ở tương lai theo giờ của chain, không theo giờ máy người gọi.
        if (deadline <= block.timestamp) revert BadDeadline();

        // BR-01: từ 1 đến 10 Nhân viên. Giới hạn trên còn chặn danh sách quá dài làm vòng lặp
        // bên dưới tốn gas vượt giới hạn block.
        if (members.length < 1 || members.length > MAX_MEMBERS) revert BadMembers();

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
            address member = members[memberIndex];

            // Phát hiện trùng nhờ chính mapping đang ghi: taskId mới nên mapping ban đầu trống,
            // gặp lại một ví đã đánh dấu tức là ví đó xuất hiện hai lần. Không cần vòng lặp lồng.
            if (isMember[taskId][member]) revert BadMembers();

            // Thành viên phải là Nhân viên đang hoạt động. Chặn Lãnh đạo, ví chưa đăng ký và
            // ví đã bị thu hồi (role None).
            if (roleOf[member] != Role.Staff) revert BadMembers();

            // Không ai được đọc nhiệm vụ mật hơn cấp mật của mình.
            if (clearanceOf[member] < classification) revert ClearanceTooLow();

            isMember[taskId][member] = true;
        }

        // BR-01: Người nộp phải nằm trong danh sách thành viên. Kiểm sau vòng lặp vì lúc này
        // mapping đã đủ, tra một lần là biết, không phải duyệt lại mảng.
        if (!isMember[taskId][submitter]) revert BadMembers();
        // Lưu ý: mọi lệnh revert ở trên hủy toàn bộ giao dịch, kể cả nextTaskId đã tăng và các
        // dòng isMember đã ghi, nên không để lại nhiệm vụ "dở dang" nào trên chain.

        // Chain chỉ giữ hash của form giao, không giữ nội dung. Sau này ai cũng tự tính lại
        // hash từ bản mã để kiểm tra form có bị sửa không (US-22).
        _emitTaskEvent(taskId, Action.Create, formHash);
    }

    /// @notice T2: Người nộp nhận nhiệm vụ (Assigned -> InProgress).
    /// @param taskId Id nhiệm vụ.
    function accept(uint256 taskId) external {
        // Chỉ người nộp được nhận, vì người nộp là người chịu trách nhiệm nộp kết quả.
        // Thành viên khác chỉ hỗ trợ qua chat.
        Task storage task = _loadTaskAsSubmitter(taskId);
        // Kiểm trạng thái để không ai "nhận lại" một nhiệm vụ đang làm hay đã xong.
        if (task.status != Status.Assigned) revert BadStatus();

        task.status = Status.InProgress;
        // Hành động nhận không kèm dữ liệu nào nên dataHash là 0 (mục 8).
        _emitTaskEvent(taskId, Action.Accept, bytes32(0));
    }

    /// @notice T3: Thành viên báo không thực hiện được, trạng thái giữ nguyên.
    /// @param taskId Id nhiệm vụ.
    /// @param reasonHash SHA-256 của bản mã lý do (ct nối iv).
    function reportCannotDo(uint256 taskId, bytes32 reasonHash) external {
        // Bất kỳ thành viên nào cũng báo được, không riêng người nộp: người hỗ trợ cũng có thể
        // thấy việc không làm nổi (thiếu quyền truy cập, sai yêu cầu...).
        Task storage task = _loadTaskAsMember(taskId);
        // Chỉ khi việc còn đang mở và chưa nộp. Đã nộp thì Lãnh đạo đang xem bài, phản hồi lúc
        // đó không còn ý nghĩa; đã kết thúc thì nhiệm vụ chỉ đọc (BR-08).
        if (task.status != Status.Assigned && task.status != Status.InProgress) revert BadStatus();

        // BR-04: KHÔNG đổi trạng thái, KHÔNG tự hủy. Chain chỉ ghi lại "đã có phản hồi" kèm hash
        // lý do, để Lãnh đạo tự quyết định hủy (T7) hay trao đổi qua chat cho làm tiếp.
        _emitTaskEvent(taskId, Action.Feedback, reasonHash);
    }

    /// @notice T4: Người nộp nộp kết quả (InProgress -> Submitted).
    /// @param taskId Id nhiệm vụ.
    /// @param submissionHash Hash form nộp do server tính.
    function submit(uint256 taskId, bytes32 submissionHash) external {
        Task storage task = _loadTaskAsSubmitter(taskId);
        // Chỉ nộp khi đang làm: chưa nhận thì chưa được nộp, đã nộp thì phải chờ Lãnh đạo xem.
        if (task.status != Status.InProgress) revert BadStatus();

        task.status = Status.Submitted;
        // Lưu hash bài nộp mới nhất để trình duyệt đọc thẳng từ chain mà so với bản mã
        // server đưa ra. Các phiên bản cũ vẫn còn trong lịch sử sự kiện Submit (BR-05).
        task.lastSubmissionHash = submissionHash;
        _emitTaskEvent(taskId, Action.Submit, submissionHash);
    }

    /// @notice T5: Lãnh đạo yêu cầu làm lại (Submitted -> InProgress).
    /// @param taskId Id nhiệm vụ.
    /// @param reasonHash SHA-256 của bản mã lý do (ct nối iv).
    function requestRework(uint256 taskId, bytes32 reasonHash) external {
        Task storage task = _loadTaskAsLeader(taskId);
        // Chỉ yêu cầu làm lại khi có bài nộp để chê.
        if (task.status != Status.Submitted) revert BadStatus();

        task.status = Status.InProgress;
        // Đếm số lần làm lại để Lãnh đạo và người chấm thấy nhiệm vụ đã qua mấy vòng.
        // Không reset lastSubmissionHash: hash bài cũ vẫn là bằng chứng bài đã bị trả lại.
        task.reworkCount += 1;
        _emitTaskEvent(taskId, Action.Rework, reasonHash);
    }

    /// @notice T6: Lãnh đạo ghi nhận hoàn thành (Submitted -> Completed).
    /// @param taskId Id nhiệm vụ.
    /// @param chatDigest Dấu vân tay toàn bộ chat; 32 byte 0 nếu không có tin nào.
    function complete(uint256 taskId, bytes32 chatDigest) external {
        Task storage task = _loadTaskAsLeader(taskId);
        // Chỉ hoàn thành khi đã có bài nộp để duyệt.
        if (task.status != Status.Submitted) revert BadStatus();

        task.status = Status.Completed;
        // Server xóa chat sau bước này (BR-06), nên dấu vân tay chat ghi ở đây là bằng chứng
        // duy nhất còn lại rằng cuộc trao đổi từng có và chưa bị sửa.
        _emitTaskEvent(taskId, Action.Complete, chatDigest);
    }

    /// @notice T7: Lãnh đạo hủy nhiệm vụ (Assigned, InProgress hoặc Submitted -> Cancelled).
    /// @param taskId Id nhiệm vụ.
    /// @param chatDigest Dấu vân tay toàn bộ chat; 32 byte 0 nếu không có tin nào.
    function cancel(uint256 taskId, bytes32 chatDigest) external {
        Task storage task = _loadTaskAsLeader(taskId);
        // Hủy được ở mọi trạng thái còn mở. Đã Completed hoặc Cancelled thì không mở lại được
        // để hủy lần nữa (BR-08).
        if (
            task.status != Status.Assigned &&
            task.status != Status.InProgress &&
            task.status != Status.Submitted
        ) revert BadStatus();

        task.status = Status.Cancelled;
        // Hủy cũng xóa chat như hoàn thành, nên cũng phải ghi dấu vân tay chat.
        _emitTaskEvent(taskId, Action.Cancel, chatDigest);
    }

    // ---------- Hàm nội bộ dùng chung ----------
    // Dấu gạch dưới đầu tên là quy ước Solidity cho hàm private: nhìn là biết không gọi từ ngoài.

    // Ba hàm _loadTaskAs... dưới đây đều kiểm hai lớp:
    //   1. Người gọi có đúng vị trí TRONG NHIỆM VỤ NÀY không (leader, submitter, thành viên).
    //      Vị trí này ghi lúc tạo và cố định (BR-02).
    //   2. Ngay lúc gọi, ví đó còn đúng vai trò và đủ cấp mật không. Vai trò và cấp mật có thể
    //      đổi sau khi giao việc (Quản trị viên thu hồi ví, hạ cấp mật). Chỉ kiểm lớp 1 thì một
    //      ví đã bị thu hồi vẫn tiếp tục nhận, nộp, hủy nhiệm vụ cũ được (M03-R06).
    // Nhiệm vụ không tồn tại có leader = submitter = address(0), không ví nào trùng, nên bị chặn
    // ngay ở lớp 1.

    /// @dev Đọc nhiệm vụ và bắt người gọi phải là Lãnh đạo CỦA NHIỆM VỤ NÀY, còn hoạt động.
    ///      So với task.leader chứ không chỉ "có vai trò Leader": nếu không thì Lãnh đạo khác
    ///      cũng làm lại, hoàn thành, hủy được nhiệm vụ không phải của mình.
    function _loadTaskAsLeader(uint256 taskId) private view returns (Task storage task) {
        task = tasks[taskId];
        if (msg.sender != task.leader || roleOf[msg.sender] != Role.Leader) revert NotLeader();
        _requireClearanceFor(task);
    }

    /// @dev Đọc nhiệm vụ và bắt người gọi phải là Người nộp của nhiệm vụ này, còn là Nhân viên.
    function _loadTaskAsSubmitter(uint256 taskId) private view returns (Task storage task) {
        task = tasks[taskId];
        if (msg.sender != task.submitter || roleOf[msg.sender] != Role.Staff) revert NotSubmitter();
        _requireClearanceFor(task);
    }

    /// @dev Đọc nhiệm vụ và bắt người gọi phải là một thành viên còn là Nhân viên.
    function _loadTaskAsMember(uint256 taskId) private view returns (Task storage task) {
        task = tasks[taskId];
        if (!isMember[taskId][msg.sender] || roleOf[msg.sender] != Role.Staff) revert NotMember();
        _requireClearanceFor(task);
    }

    /// @dev Cấp mật HIỆN TẠI của người gọi phải đủ đọc nhiệm vụ. Lúc tạo đã kiểm, nhưng kiểm lại ở
    ///      mỗi hành động vì cấp mật có thể bị hạ sau đó. Server (M02) cũng chặn hạ cấp mật khi còn
    ///      nhiệm vụ mở, đây là lớp thứ hai phòng khi server bị vượt qua.
    function _requireClearanceFor(Task storage task) private view {
        if (clearanceOf[msg.sender] < task.classification) revert ClearanceTooLow();
    }

    /// @dev Phát TaskEvent theo một khuôn duy nhất. Gom vào một chỗ để không hàm nào quên ghi
    ///      người thực hiện hay thời gian, và để mỗi hàm đổi trạng thái phát ĐÚNG MỘT sự kiện
    ///      (M03-R05). Server (M04) dựa vào sự kiện này để cập nhật database.
    function _emitTaskEvent(uint256 taskId, Action action, bytes32 dataHash) private {
        emit TaskEvent(taskId, action, msg.sender, dataHash, uint64(block.timestamp));
    }
}
