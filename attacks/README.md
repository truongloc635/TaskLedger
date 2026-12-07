# attacks (gói M10)

Script tấn công WebSocket cho đề bài 20. Chỉ chạy được tới `localhost` (xem `lib/guard.js`).

- `npm run attack -- A4` chạy kịch bản A4. Mỗi kịch bản là một file `scenarios/<mã>.js` xuất `export default async ({ target }) => { ... }`.
- `lib/csv.js` ghi kết quả vào `results/results.csv`.
- `evil/` chứa trang web lạ cho kịch bản A7.

Mô tả 12 kịch bản và kết quả mong đợi: mục 11.3 tài liệu thiết kế, tài liệu gói M10.
