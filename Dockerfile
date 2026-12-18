# GĐ4 microservice: MỘT image cho cả 4 tiến trình (gateway, identity, task, ledger).
# Vì sao một image: cả 4 dùng chung server/src/platform và cùng node_modules; mỗi container chỉ khác
# lệnh chạy (command trong docker-compose.yml). Build một lần, đỡ tốn dung lượng và thời gian.
#
# Image KHÔNG chứa bí mật: không có .env, certs/, server/keys/ (xem .dockerignore). Bí mật đi vào lúc
# chạy qua biến môi trường của compose; chứng chỉ HTTPS gắn từ ./certs; khóa ví, khóa ký nằm ở volume.
#
# Build: docker compose --profile services build   (npm run services:up tự build)

# ---------- Bước 1: chép package.json trước để Docker cache lại bước npm ci ----------
# Chỉ khi package.json hoặc package-lock.json đổi thì mới cài lại thư viện; sửa code thì bỏ qua bước này.
FROM node:24-slim AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY contracts/package.json contracts/
COPY server/package.json server/
COPY client/package.json client/
COPY attacks/package.json attacks/

# ---------- Bước 2: build giao diện React thành file tĩnh (client/dist) ----------
FROM manifests AS client-build
RUN npm ci --workspace client --include-workspace-root=false --no-audit --no-fund
COPY shared/ shared/
COPY client/ client/
RUN npm run build --workspace client

# ---------- Bước 3: thư viện chạy server (bỏ devDependencies như supertest, solc) ----------
FROM manifests AS server-deps
RUN npm ci --workspace server --omit=dev --include-workspace-root=false --no-audit --no-fund

# ---------- Bước 4: image chạy thật ----------
FROM server-deps AS runtime
ENV NODE_ENV=production \
    TASKLEDGER_MODE=services \
    CLIENT_DIST_DIR=client/dist
COPY shared/ shared/
# contracts: chỉ cần package.json và build/AnchorRegistry.json (ABI + bytecode đã build sẵn, đã commit)
COPY contracts/build/ contracts/build/
COPY server/src/ server/src/
COPY server/scripts/ server/scripts/
COPY --from=client-build /app/client/dist/ client/dist/
# Tạo sẵn thư mục mà volume sẽ gắn vào, giao cho user node: volume mới tạo lấy quyền theo thư mục này,
# nên tiến trình chạy bằng node (không phải root) vẫn ghi được khóa, file đính kèm.
RUN mkdir -p server/keys server/uploads certs && chown -R node:node server/keys server/uploads
# Không chạy bằng root: lỡ có lỗ hổng thì kẻ tấn công cũng chỉ có quyền của user node trong container.
USER node
# Mặc định chạy gateway; compose đặt command riêng cho từng service.
CMD ["node", "server/src/gateway/main.js"]
