# Dịch vụ xác thực NRApp

Dịch vụ xác thực NRApp là microservice NestJS phụ trách lưu credential, kiểm tra
mật khẩu, đăng nhập OTP, đăng nhập Google, phiên JWT và các thao tác tài
khoản/role. Ứng dụng mobile và web truy cập service thông qua API Gateway;
endpoint introspection dùng cho giao tiếp giữa Gateway và Auth.

## Trách nhiệm

- Lưu credential trong PostgreSQL với email duy nhất, password hash và role ứng
  dụng (`user` hoặc `admin`).
- Đăng ký tài khoản và bắt đầu luồng đăng nhập bằng mật khẩu với OTP email gồm
  sáu chữ số.
- Lưu OTP cùng trạng thái giới hạn request/số lần thử trong Redis. OTP hết hạn
  sau năm phút, mỗi email chỉ yêu cầu OTP tối đa một lần trong một phút và việc
  xác thực bị giới hạn năm lần sai.
- Cấp access token và refresh token. ID của refresh token được lưu trong Redis và
  xoay vòng nguyên tử khi làm mới phiên.
- Kiểm tra Google ID token khi đã cấu hình `GOOGLE_WEB_CLIENT_ID`.
- Kiểm tra access token cho Gateway và trả về role hiện tại của credential; việc
  tài khoản bị xóa hoặc role thay đổi sẽ được phản ánh khi introspection (ngoại
  trừ thời gian cache identity tùy chọn đã cấu hình).
- Phát hành event outbox giao dịch vào queue RabbitMQ `user-profile-sync` khi
  credential được tạo, cập nhật hoặc xóa.

User service vẫn sở hữu read model username/profile. Auth đọc dữ liệu này qua
kết nối nội bộ khi tạo phiên và phát event thay đổi credential qua outbox, không
ghi trực tiếp vào database của User.

## Kho dữ liệu

- **PostgreSQL riêng** (container `auth-postgres`, đặt cùng máy với ứng dụng) giữ bảng
  `credentials` (email duy nhất) và `auth_outbox_events`. Lý do:
  - Mọi request có JWT khiến Gateway gọi introspect, tức một lần đọc `credentials` theo
    khóa chính. Đặt cùng máy nên tốn dưới một mili giây, thay vì một lần đi về tới
    MongoDB Atlas (ping khoảng 202 ms) trên mỗi lần cache identity hết hạn.
  - Credential và sự kiện đồng bộ profile phải commit cùng nhau. Đây là outbox giao dịch,
    bài toán kinh điển của CSDL quan hệ: một transaction thường, và worker nhận sự kiện
    bằng `FOR UPDATE SKIP LOCKED` nên nhiều worker không bao giờ nhận trùng. Bản MongoDB
    phải có replica set chỉ vì điều này.
  - Schema nằm trong `src/database/migrations.ts` và tự áp dụng khi khởi động. Sự kiện
    đã gửi được dọn sau 7 ngày bằng tác vụ định kỳ của publisher (PostgreSQL không có TTL).
- **Redis** giữ OTP (5 phút), khóa giới hạn gửi OTP (60 giây), đếm lần nhập sai và id
  refresh token (30 ngày). Đây là dữ liệu tạm có TTL nên đúng chỗ. Redis chạy
  `noeviction`: đầy bộ nhớ thì ghi lỗi chứ không đá refresh token đi.

Id tài khoản vẫn là ObjectId 24 ký tự hex vì nó là `userId` ở mọi service khác. Đánh giá đầy
đủ: [docs/DATA_STORES.md](../docs/DATA_STORES.md).

### Chuyển dữ liệu từ MongoDB (cutover một lần)

Auth là service nhạy cảm nhất nên làm theo đúng thứ tự, lúc ít người dùng:

1. **Dựng PostgreSQL trên VPS.** Thêm service `auth-postgres` vào Compose đang chạy trên VPS
   (mẫu ở `compose.yaml` và `compose.vps.yaml`), đặt `AUTH_POSTGRES_USER/PASSWORD/DB`, rồi
   `docker compose up -d --wait auth-postgres`. Container Auth cần thêm `AUTH_DB_HOST=auth-postgres`,
   `AUTH_DB_PORT=5432`, `AUTH_DB_USER`, `AUTH_DB_PASSWORD`, `AUTH_DB_NAME`. Compose trên VPS được
   quản lý riêng nên sửa file trong repo này không tự đổi gì ở đó.
2. **Chạy thử, chưa ghi gì.** Từ máy có quyền tới Atlas và tới PostgreSQL của VPS (ví dụ qua SSH tunnel):

   ```bash
   npm ci && npm run build
   MONGO_URL='mongodb+srv://…' MONGO_DB_NAME=nrapp \
   AUTH_DB_HOST=127.0.0.1 AUTH_DB_PORT=5435 AUTH_DB_USER=… AUTH_DB_PASSWORD=… AUTH_DB_NAME=… \
   npm run migrate:from-mongo -- --dry-run
   ```

   Lệnh chỉ đọc MongoDB, ghi trong một transaction rồi ROLLBACK, và in số lượng đọc, ghi, bỏ qua
   kèm lý do từng bản ghi bị bỏ (thiếu email hoặc passwordHash, trùng email, id hỏng). Role cũ ngoài
   `admin` được hạ về `user`, đúng như `normalizeAppRole` vẫn làm khi đọc. Xử lý các bản ghi bị bỏ
   trước khi tiếp tục.
3. **Dừng Auth, chuyển thật.** Dừng container Auth cũ (để không có tài khoản hay đổi role nào ghi
   vào Atlas sau lần chuyển), chạy lại lệnh trên không có `--dry-run`. Chạy lại nhiều lần an toàn.
   Chỉ các sự kiện outbox **chưa gửi** được chuyển; sự kiện đã gửi chỉ để tra cứu.
4. **Triển khai bản mới.** Image Auth bản PostgreSQL khởi động, chạy migration và gửi nốt các sự
   kiện đã chuyển sang `user-profile-sync`. Nếu kết nối PostgreSQL lỗi thì service không khởi động
   được và bộ nhận triển khai quay về image cũ (vẫn đọc Atlas).
5. **Kiểm tra rồi mới dọn.** Đăng nhập, làm mới token, đổi role bằng một tài khoản thử; kiểm tra
   `auth_outbox_events` tiến về đã gửi. Giữ collection `credentials` trong Atlas một thời gian làm bản
   dự phòng; xóa sau khi `auth.dump` đã xuất hiện trong backup (xem `nrapp-backup/README.md`).

Quay lại MongoDB nghĩa là triển khai lại image cũ; tài khoản tạo hoặc đổi sau cutover chỉ nằm ở
PostgreSQL và không tự quay về Atlas.

## HTTP API

Tất cả route nghiệp vụ nằm dưới `/api/auth`.

| Method | Path | Quyền | Mục đích |
| --- | --- | --- | --- |
| `POST` | `/register` | Công khai | Tạo credential và enqueue việc tạo profile |
| `POST` | `/login` | Công khai | Kiểm tra mật khẩu và gửi OTP qua RabbitMQ |
| `POST` | `/verify` | Công khai | Kiểm tra OTP và cấp access/refresh token |
| `POST` | `/refresh` | Công khai | Xoay vòng refresh token và cấp phiên mới |
| `POST` | `/login-google` | Công khai | Kiểm tra Google ID token và cấp phiên |
| `POST` | `/introspect` | Gateway nội bộ | Kiểm tra access token và trả về identity hiện tại |
| `GET` | `/me` | Đã xác thực | Đọc credential hiện tại |
| `PATCH` | `/me/email` | Đã xác thực | Đổi email tài khoản hiện tại |
| `DELETE` | `/me` | Đã xác thực | Xóa tài khoản hiện tại |
| `GET` | `/users/:userId` | Admin | Đọc credential của user khác |
| `DELETE` | `/users/:userId` | Admin | Xóa tài khoản user khác |
| `PATCH` | `/users/:userId/role` | Admin | Đổi role của user khác |

`GET /health` và `GET /health/live` trả về trạng thái liveness của service.
Các route tài khoản được bảo vệ yêu cầu header identity có chữ ký do Gateway
gửi; client không gọi trực tiếp các route này.

## Dependency và cấu hình

Service cần PostgreSQL, Redis, RabbitMQ và User service nội bộ. Credential và outbox được ghi
cùng nhau trong một transaction PostgreSQL.

Sao chép `.env.example` thành `.env` rồi điền giá trị theo môi trường:

```env
PORT=4000
AUTH_DB_HOST=127.0.0.1
AUTH_DB_PORT=5435
AUTH_DB_USER=
AUTH_DB_PASSWORD=
AUTH_DB_NAME=
REDIS_URL=redis://localhost:6379
USER_SERVICE=http://localhost:5000
JWT_SECRET=replace_with_at_least_32_random_bytes
GOOGLE_WEB_CLIENT_ID=your_google_web_client_id
AUTH_INTERNAL_SECRET=replace_with_a_long_random_shared_secret
AUTH_SIGNATURE_MAX_AGE_MS=300000

Rabbitmq_Host=localhost
Rabbitmq_Port=5672
Rabbitmq_Username=guest
Rabbitmq_Password=guest
```

`AUTH_IDENTITY_CACHE_TTL_MS` là tùy chọn và phải nằm trong khoảng `0` đến
`5000`; chỉ bật giá trị khác `0` khi chỉ có một Auth instance phục vụ traffic.
Các biến logging trong `.env.example` cấu hình application log có cấu trúc.
Không commit credential hoặc JWT secret thật.

## Chạy local

Service dùng package observability cục bộ của Logger. Đặt Logger cạnh repository
này trong thư mục backend, cài dependency và bảo đảm PostgreSQL, Redis, RabbitMQ
cùng User service đã sẵn sàng (`npm run dev` ở thư mục gốc dựng sẵn PostgreSQL, Redis
và RabbitMQ):

```bash
npm ci --prefix ../logger/packages/observability --no-audit --no-fund
npm ci
cp .env.example .env
npm run start:dev
```

Các lệnh kiểm tra:

```bash
npm run lint
npm run format:check
npm test
npm run build
```

Bộ test với PostgreSQL thật (transaction credential + outbox, nhận sự kiện song song, khóa
thuê, dọn sự kiện đã gửi) bị bỏ qua nếu không có server. Đặt `AUTH_TEST_DATABASE_URL` trỏ tới
một server cho phép tạo database; mỗi lần chạy tạo một database riêng rồi xóa:

```bash
AUTH_TEST_DATABASE_URL='postgres://user:pass@127.0.0.1:5435/postgres' npm test
```

## CI/CD

`.github/workflows/ci.yml` dùng reusable workflow kiểm tra Node.js đã pin từ
[Logger](https://github.com/lethanh2006/Logger). Push thành công vào nhánh mặc
định sẽ kích hoạt `.github/workflows/cd.yml` và deploy đúng commit thông qua
reusable VPS deployment workflow đã pin. Xem [.github/CI.md](.github/CI.md) để
biết secret cần thiết và quy trình phát hành.
