// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Sổ ghi mốc neo của chuỗi nhật ký TaskLedger (A GĐ3 microservice)
/// @notice Contract này KHÔNG giữ luật nghiệp vụ, không biết nhiệm vụ là gì. Nó chỉ làm NHÂN CHỨNG:
///         "lúc block này, dòng nhật ký số N của TaskLedger có hash H". Sau đó ai viết lại lịch sử
///         trong MySQL (kể cả có quyền root và tính lại cả chuỗi hash) thì hash dòng N sẽ lệch với
///         mốc đã ghi ở đây.
/// @dev Vì sao chỉ cho THÊM:
///      - Không có hàm sửa hay xóa mốc: nếu có thì người chiếm được ví server sửa luôn được nhân chứng.
///      - lastEventId phải tăng dần: không chèn được mốc "cũ hơn" để làm rối phép kiểm.
contract AnchorRegistry {
    struct Anchor {
        uint64 lastEventId; // id dòng nhật ký cuối cùng lúc neo
        uint64 eventCount; // tổng số dòng lúc neo (để báo "N dòng đầu không đổi")
        uint64 anchoredAt; // block.timestamp lúc neo
        bytes32 entryHash; // entry_hash của dòng lastEventId (SHA-256)
    }

    /// @notice Ví được phép neo: ví của server đã triển khai contract.
    address public immutable anchorer;

    Anchor[] private anchors;

    event Anchored(uint256 indexed index, uint64 lastEventId, uint64 eventCount, bytes32 entryHash);

    error NotAnchorer();
    error NotIncreasing(uint64 previousLastEventId, uint64 lastEventId);
    error EmptyEntryHash();

    constructor() {
        anchorer = msg.sender;
    }

    /// @notice Ghi một mốc neo mới. Chỉ ví server gọi được.
    function anchor(uint64 lastEventId, uint64 eventCount, bytes32 entryHash) external {
        if (msg.sender != anchorer) revert NotAnchorer();
        if (entryHash == bytes32(0)) revert EmptyEntryHash();
        uint256 count = anchors.length;
        if (count > 0) {
            uint64 previousLastEventId = anchors[count - 1].lastEventId;
            if (lastEventId <= previousLastEventId) revert NotIncreasing(previousLastEventId, lastEventId);
        }
        anchors.push(Anchor(lastEventId, eventCount, uint64(block.timestamp), entryHash));
        emit Anchored(count, lastEventId, eventCount, entryHash);
    }

    /// @notice Số mốc đã ghi.
    function anchorCount() external view returns (uint256) {
        return anchors.length;
    }

    /// @notice Mốc thứ index (đếm từ 0).
    function anchorAt(uint256 index) external view returns (Anchor memory) {
        return anchors[index];
    }
}
