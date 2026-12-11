// Khung chung của SC01–SC04 (chưa vào ứng dụng): bên trái bìa hồ sơ "Tuyệt mật", bên phải là form.
// Đúng bố cục trang đăng nhập của bản mẫu.

export function AuthShell({ children }) {
  return (
    <div className="login">
      <div className="art">
        <div className="brand" style={{ fontSize: 22 }}>
          Task<span>Ledger</span>
        </div>
        <div>
          <div className="folder" aria-hidden="true">
            <div className="tab" />
            <div className="back" />
            <div className="paper">
              <i />
              <i style={{ width: '60%' }} />
              <i />
              <i style={{ width: '75%' }} />
            </div>
            <div className="front" />
            <div className="seal">Tuyệt mật</div>
          </div>
          <h1>Hệ thống Quản lý Nhiệm vụ Bí mật Phi tập trung</h1>
          <p style={{ color: '#c9c1b5', maxWidth: 520, marginTop: 12 }}>
            Nội dung được mã hóa trên trình duyệt. Mọi lần giao, nộp, duyệt đều ghi lên blockchain và không ai
            sửa được.
          </p>
        </div>
        <p className="small" style={{ color: '#9d958a', margin: 0 }}>
          Phần mềm nội bộ · chỉ dành cho người được cấp tài khoản
        </p>
      </div>
      <main className="form">{children}</main>
    </div>
  );
}
