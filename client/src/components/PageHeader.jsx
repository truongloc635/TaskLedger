// Đầu trang dùng chung (giao diện 2.0, bản mẫu sc_12–sc_17): dòng nhỏ chữ hoa xanh (phân hệ), tiêu đề
// lớn, câu mô tả, và các nút bên phải (actions).
export function PageHeader({ eyebrow, title, subtitle, actions = null }) {
  return (
    <section className="flex flex-wrap items-end justify-between gap-lg">
      <div className="flex flex-col gap-xs">
        {eyebrow && (
          <p className="font-label text-label-md uppercase tracking-wider text-emerald-dark">{eyebrow}</p>
        )}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-sm">{actions}</div>}
    </section>
  );
}
