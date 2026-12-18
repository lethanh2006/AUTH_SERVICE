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
- Trả danh bạ email và role cho admin (`GET /users`).

Auth giữ email, mật khẩu và role; User service giữ username. Không bên nào chép dữ liệu của
bên kia: Gateway tạo hồ sơ bên User ngay sau khi Auth đăng ký xong, và ghép hai bên khi một
màn hình cần cả hai (`/api/user/me`, danh bạ admin). Auth chỉ đọc username qua kết nối nội
bộ khi tạo phiên; User chưa có hồ sơ thì dùng tên dự phòng.

## Kho dữ liệu

- **PostgreSQL riêng** (container `auth-postgres`, đặt cùng máy với ứng dụng) giữ bảng
  `credentials` (email duy nhất). Lý do:
  - Mọi request có JWT khiến Gateway gọi introspect, tức một lần đọc `credentials` theo
    khóa chính. Đặt cùng máy nên tốn dưới một mili giây, thay vì một lần đi về tới
    MongoDB Atlas (ping khoảng 202 ms) trên mỗi lần cache identity hết hạn.
  - Email phải duy nhất kể cả khi hai người đăng ký cùng lúc: ràng buộc `UNIQUE` của
    PostgreSQL chặn việc này ngay trong database.
  - Truy cập qua TypeORM: entity trong `src/database/entities/`, migration trong
    `src/database/migrations/` tự chạy khi khởi động (bảng `auth_migrations`; tắt bằng
    `AUTH_DB_RUN_MIGRATIONS=false`).
- **Redis** giữ OTP (5 phút), khóa giới hạn gửi OTP (60 giây), đếm lần nhập sai và id
  refresh token (30 ngày). Đây là dữ liệu tạm có TTL nên đúng chỗ. Redis chạy
  `noeviction`: đầy bộ nhớ thì ghi lỗi chứ không đá refresh token đi.

Id tài khoản vẫn là ObjectId 24 ký tự hex vì nó là `userId` ở mọi service khác. Đánh giá đầy
đủ: [docs/DATA_STORES.md](../docs/DATA_STORES.md).

## HTTP API

Tất cả route nghiệp vụ nằm dưới `/api/auth`.

| Method | Path | Quyền | Mục đích |
| --- | --- | --- | --- |
| `POST` | `/register` | Công khai | Tạo credential (Gateway tạo hồ sơ bên User sau đó) |
| `POST` | `/login` | Công khai | Kiểm tra mật khẩu và gửi OTP qua RabbitMQ |
| `POST` | `/verify` | Công khai | Kiểm tra OTP và cấp access/refresh token |
| `POST` | `/refresh` | Công khai | Xoay vòng refresh token và cấp phiên mới |
| `POST` | `/login-google` | Công khai | Kiểm tra Google ID token và cấp phiên |
| `POST` | `/introspect` | Gateway nội bộ | Kiểm tra access token và trả về identity hiện tại |
| `GET` | `/me` | Đã xác thực | Đọc credential hiện tại |
| `PATCH` | `/me/email` | Đã xác thực | Đổi email tài khoản hiện tại |
| `DELETE` | `/me` | Đã xác thực | Xóa tài khoản hiện tại |
| `GET` | `/users` | Admin | Email và role của mọi tài khoản (Gateway ghép với username) |
| `GET` | `/users/:userId` | Admin | Đọc credential của user khác |
| `DELETE` | `/users/:userId` | Admin | Xóa tài khoản user khác |
| `PATCH` | `/users/:userId/role` | Admin | Đổi role của user khác |

`GET /health` và `GET /health/live` trả về trạng thái liveness của service.
Các route tài khoản được bảo vệ yêu cầu header identity có chữ ký do Gateway
gửi; client không gọi trực tiếp các route này.

## Dependency và cấu hình

Service cần PostgreSQL, Redis, RabbitMQ (gửi OTP sang Mail) và User service nội bộ (đọc
username khi tạo phiên).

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

Migration TypeORM tự chạy khi service khởi động. Xem, chạy hoặc hoàn tác bằng tay (đọc `.env`
như service):

```bash
npm run migration:show
npm run migration:run
npm run migration:revert
```

Bộ test với PostgreSQL thật (migration, email duy nhất, đổi role, xóa, introspect, danh bạ
admin) bị bỏ qua nếu không có server. Đặt `AUTH_TEST_DATABASE_URL` trỏ tới
một server cho phép tạo database; mỗi lần chạy tạo một database riêng rồi xóa:

```bash
AUTH_TEST_DATABASE_URL='postgres://user:pass@127.0.0.1:5435/postgres' npm test
```

## CI

`.github/workflows/ci.yml` dùng reusable workflow kiểm tra Node.js đã pin từ
[Logger](https://github.com/lethanh2006/Logger). Xem [.github/CI.md](.github/CI.md).
