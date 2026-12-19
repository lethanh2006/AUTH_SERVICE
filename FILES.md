# Auth: giải thích từng file

Tài liệu này đi qua từng file trong repo `auth`: file đó làm gì, ai gọi nó và vì sao nó có mặt. `README.md` liệt kê API và cách chạy; đây là bản chi tiết theo file.

- Các file khung Nest (`main.ts`, `core/`, phần lớn `common/`) là bản sao của `todo`. Phần giải thích đầy đủ nằm ở [`todo/FILES.md`](../todo/FILES.md); ở đây chỉ ghi điểm khác.
- Auth là bản mẫu cho lớp PostgreSQL. `src/database/` và cách viết repository của workschedule và payment chép theo auth, nên phần đó được giải thích đầy đủ ở đây.

## 1. Service này làm gì

- Giữ tài khoản (`credentials`): email, mật khẩu đã băm, vai trò (`admin` hoặc `user`). Tên người dùng (`username`) thuộc service User, không nằm ở đây.
- Đăng ký, đăng nhập hai bước (mật khẩu rồi mã OTP gửi qua email), đăng nhập Google, cấp và làm mới token.
- Introspection: với mọi request có JWT, Gateway gọi `POST /api/auth/introspect` để hỏi "token này còn dùng được không, người này hiện có vai trò gì".
- Quản lý tài khoản: xem, đổi email, xoá tài khoản của mình; admin xem, xoá, đổi vai trò người khác và lấy danh bạ email/vai trò.
- Chạy ở cổng 4000. Dữ liệu: PostgreSQL `auth-postgres` (cổng 5435 ở máy dev), bảng `credentials`; Redis giữ OTP, bộ đếm và id refresh token.
- Auth không gọi service nào qua HTTP. Nó chỉ gửi message vào hàng đợi RabbitMQ `send-otp` để service Mail gửi email.

## 2. Các luồng chính

### Đăng ký

1. Client gọi Gateway `POST /api/auth/register` với `email`, `password`, `username`.
2. Gateway chỉ chuyển `email`, `password` sang Auth. `AuthService.register` từ chối email đã có (`EMAIL_TAKEN`), băm mật khẩu bằng bcrypt rồi tạo tài khoản vai trò `user` qua `CredentialService.create`.
3. Auth trả `userId`. Gateway gọi User tạo hồ sơ với `username` vừa nhập (làm sau khi Auth đã ghi xong; lỗi chỉ ghi log).

### Đăng nhập bằng mật khẩu và OTP

1. `POST /login`: `AuthService.login` kiểm tra email và mật khẩu (sai một trong hai đều trả `LOGIN_INVALID`), chặn xin mã lại trong 60 giây (`OTP_RESEND_TOO_SOON`), sinh mã 6 chữ số, lưu vào Redis 5 phút, xoá bộ đếm nhập sai rồi gửi message `{ to, subject, body }` vào hàng đợi `send-otp`.
2. Mail nhận message và gửi email.
3. `POST /verify`: `AuthService.verifyOtp` so mã; sai thì tăng bộ đếm, sai đến lần thứ 5 thì xoá mã và trả `OTP_TOO_MANY_ATTEMPTS`. Đúng thì xoá mã và bộ đếm, cấp access token và refresh token (`issueSessionTokens`).
4. Gateway tạo hồ sơ bên User nếu chưa có (tên lấy phần trước `@` của email) rồi trả phiên cho client.

Mã OTP và khoá 60 giây được ghi vào Redis trước khi gửi message. Nếu RabbitMQ lỗi, client nhận 500 và phải đợi hết 60 giây mới xin được mã mới.

### Đăng nhập Google

`POST /login-google` với `token` là Google ID token. `AuthService.loginWithGoogle` nhờ Google kiểm tra token (đúng `GOOGLE_WEB_CLIENT_ID`), yêu cầu email đã xác minh, tạo tài khoản nếu email chưa có (mật khẩu ngẫu nhiên không ai biết), cấp phiên và trả thêm `googleName`. Gateway dùng `googleName` đặt tên khi tạo hồ sơ lần đầu rồi bỏ trường này khỏi phiên trả cho client.

### Làm mới phiên

`POST /refresh` với `refreshToken`. Mỗi tài khoản chỉ có một refresh token còn hiệu lực: id của nó (`jti`) nằm ở key Redis `refresh_token:<userId>`. Làm mới thì đổi id cũ sang id mới trong một lệnh nguyên tử; token cũ dùng lại sẽ nhận `REFRESH_TOKEN_REVOKED`. Đăng nhập lại cũng ghi đè id này, nên refresh token của thiết bị đăng nhập trước hết hiệu lực (access token của thiết bị đó vẫn dùng được tới khi hết hạn).

### Introspection

Gateway gọi `POST /introspect` với header `Authorization: Bearer <access token>`. `AuthService.validateToken`:

1. Kiểm tra chữ ký và hạn của JWT; refresh token không được dùng ở đây.
2. Đọc `id`, `email`, `role` hiện tại từ PostgreSQL (`CredentialService.findIdentity`, có gộp lượt đọc và cache tuỳ chọn).
3. Trả `{ valid: true, user: { _id, email, role } }`. Token sai: `TOKEN_INVALID`; tài khoản đã xoá: `ACCOUNT_DELETED` (đều 401).

Access token sống 7 ngày, nhưng vì mỗi request đều introspect nên xoá tài khoản hay đổi vai trò có hiệu lực ngay ở request tiếp theo. Lỗi PostgreSQL ở bước 2 được ném tiếp thành 500, không biến thành "token không hợp lệ", để người dùng không bị đăng xuất oan khi DB trục trặc.

## 3. Thuật ngữ

Thuật ngữ của Nest (module, provider, DTO, guard, filter…) xem `todo/FILES.md`. Phần riêng của auth:

| Từ | Nghĩa trong dự án này |
| --- | --- |
| PostgreSQL | CSDL quan hệ: dữ liệu nằm trong bảng có cột cố định, mỗi dòng là một bản ghi. |
| Khoá chính (`PRIMARY KEY`) | Cột định danh duy nhất của mỗi dòng (`credentials.id`). |
| Ràng buộc (`UNIQUE`, `CHECK`) | Luật do chính database giữ. `UNIQUE` cấm hai dòng trùng giá trị; `CHECK` cấm giá trị ngoài điều kiện (vai trò chỉ được `admin` hoặc `user`). Code có quên kiểm tra thì database vẫn chặn. |
| `DOMAIN` | Kiểu dữ liệu tự đặt tên, kèm luật. `object_id` là `text` phải khớp 24 ký tự hex. |
| `timestamptz` | Thời điểm có múi giờ; PostgreSQL lưu theo UTC. |
| TypeORM | Thư viện ORM: viết truy vấn bằng object TypeScript thay vì SQL tay. |
| Entity | Class ánh xạ một bảng; mỗi thuộc tính có decorator `@Column` là một cột. |
| DataSource | Kết nối tới database cùng cấu hình (entity, migration, pool). Repository tiêm `DataSource` rồi lấy `getRepository(Entity)` để truy vấn. |
| Migration | File thay đổi cấu trúc database. `up` áp thay đổi, `down` hoàn tác. TypeORM chạy theo thứ tự số đầu tên file và ghi những file đã chạy vào bảng `auth_migrations`. |
| Transaction | Nhóm câu lệnh cùng thành công hoặc cùng bị huỷ. |
| Pool kết nối | Nhóm kết nối mở sẵn tới database, dùng lại cho các request thay vì mở mới mỗi lần. |
| Redis, TTL | Kho key-value trong RAM. Mỗi key có thể có TTL: hết thời gian thì Redis tự xoá. |
| Lua script trong Redis | Đoạn lệnh Redis chạy liền một mạch, không lệnh nào chen vào giữa, nên "đọc rồi ghi" trở thành một thao tác nguyên tử. |
| RabbitMQ, queue | Hệ thống hàng đợi message. Auth bỏ message vào queue `send-otp`; Mail lấy ra xử lý. Hai bên không cần chạy cùng lúc. |
| Publisher confirm | RabbitMQ báo lại cho bên gửi rằng message đã được nhận và lưu. Auth chờ báo này rồi mới coi là gửi xong. |
| JWT | Chuỗi gồm dữ liệu và chữ ký. Ai có khoá bí mật mới tạo được chữ ký đúng; ai cũng đọc được dữ liệu nên không đặt bí mật trong đó. |
| Access token, refresh token | Access token gửi kèm mỗi request (sống 7 ngày). Refresh token chỉ dùng để xin phiên mới (sống 30 ngày). |
| `HS256` | Thuật toán ký JWT bằng HMAC-SHA256 với một khoá dùng chung. |
| bcrypt | Hàm băm mật khẩu cố ý chậm và có muối ngẫu nhiên, nên lộ database cũng khó dò ra mật khẩu. |
| OTP | Mã dùng một lần, ở đây là 6 chữ số gửi qua email. |
| Introspection | Hỏi service phát token xem token còn dùng được không và danh tính hiện tại là gì. |

## 4. Cây thư mục

```text
auth/
├── .github/CI.md, .github/workflows/ci.yml   CI (giống todo)
├── .env.example                              mẫu biến môi trường
├── README.md                                 API, kho dữ liệu, cách chạy
├── FILES.md                                  tài liệu này
├── eslint.config.mjs, .prettierrc            giống todo
├── nest-cli.json, tsconfig*.json             giống todo
├── package.json, package-lock.json           dependency và script
└── src/
    ├── main.ts, app.module.ts
    ├── core/core.module.ts
    ├── database/                             kết nối PostgreSQL, entity, migration
    ├── common/
    │   ├── config/jwt-secret.ts              kiểm tra JWT_SECRET
    │   ├── utils/in-flight-reads.ts          gộp lượt đọc, cache danh tính
    │   └── decorators/ enums/ errors/ filters/ guards/ interfaces/
    │       logging/ middleware/ security/ utils/
    └── modules/
        ├── auth/                             nghiệp vụ tài khoản và phiên
        ├── redis/                            client Redis
        ├── rabbitmq/                         gửi message vào RabbitMQ
        └── health/                           /health, /health/live
```

## 5. File ở gốc repo

`eslint.config.mjs`, `.prettierrc`, `nest-cli.json`, `tsconfig.json`, `tsconfig.build.json`, `.github/` giống hệt todo.

### `package.json`

So với todo:

| Thêm | Vì sao |
| --- | --- |
| Script `migration:run`, `migration:show`, `migration:revert` | Build rồi chạy CLI TypeORM trên `dist/database/data-source.js`: áp các migration chưa chạy, xem danh sách đã/chưa chạy, hoàn tác migration gần nhất. Bản `:compiled` bỏ bước build. |
| Script `test:debug` | Chạy Jest dưới debugger của Node (`--inspect-brk`), dùng `ts-node` và `tsconfig-paths`. |
| `@nestjs/typeorm`, `typeorm`, `pg` | Kết nối và truy vấn PostgreSQL (`pg` là driver). |
| `@nestjs/jwt` | Ký và kiểm tra JWT. |
| `bcryptjs` | Băm và so mật khẩu; bản thuần JavaScript nên không cần biên dịch module native. |
| `google-auth-library` | Kiểm tra Google ID token. |
| `redis` | Client Redis. |
| `amqplib` | Client RabbitMQ. |
| `@types/pg`, `ts-node`, `tsconfig-paths` (dev) | Kiểu cho `pg`; chạy TypeScript trực tiếp cho `test:debug`. |

Không có `@nestjs/mongoose` và `mongoose`. Script `dev` của todo cũng không có ở đây (dùng `start:dev`).

### `.env.example`

| Biến | Ý nghĩa |
| --- | --- |
| `NODE_ENV` | Môi trường chạy. |
| `PORT` | Cổng HTTP, mặc định 4000. |
| `AUTH_DB_HOST`, `AUTH_DB_PORT` | Máy và cổng PostgreSQL; code mặc định `127.0.0.1` và 5432, file mẫu ghi 5435 cho container dev. |
| `AUTH_DB_USER`, `AUTH_DB_PASSWORD`, `AUTH_DB_NAME` | Bắt buộc; thiếu thì service không khởi động. Mặc định máy dev: `postgres` / `123456` / `nrapp`. `npm run dev` ở `backend/` tự điền các biến `AUTH_DB_*`. |
| `AUTH_DB_SSL` | `true` thì kết nối có SSL và bắt buộc chứng chỉ hợp lệ. |
| `AUTH_DB_RUN_MIGRATIONS` | `false` thì không tự chạy migration khi khởi động. |
| `REDIS_URL` | Địa chỉ Redis, mặc định `redis://localhost:6379`. |
| `JWT_SECRET` | Khoá ký JWT, tối thiểu 32 byte; phải giống Gateway và Chat (hai bên đó cũng kiểm tra JWT). |
| `GOOGLE_WEB_CLIENT_ID` | Client ID OAuth web; Google ID token phải được cấp cho client này. Trống thì đăng nhập Google trả 500. |
| `AUTH_INTERNAL_SECRET` | Khoá HMAC dùng chung với Gateway; để trống thì Auth dùng `JWT_SECRET` (giữ tương thích cấu hình cũ). |
| `AUTH_SIGNATURE_MAX_AGE_MS` | Độ lệch tối đa của timestamp chữ ký Gateway, mặc định 5 phút. |
| `Rabbitmq_Host`, `Rabbitmq_Port`, `Rabbitmq_Username`, `Rabbitmq_Password` | Kết nối RabbitMQ. Code cũng nhận `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_AMQP_HOST_PORT` (xem phần RabbitMQ). |
| `LOG_LEVEL`, `LOG_FORMAT`, `DEPLOYMENT_ENVIRONMENT` | Như todo. |

Biến tuỳ chọn không có trong file mẫu: `AUTH_IDENTITY_CACHE_TTL_MS` (0–5000 ms, mặc định 0), xem `CredentialService`.

### `.gitignore`

Bản mẫu của Nest CLI (khác bản mẫu Next.js của todo): bỏ qua `dist`, `node_modules`, log, `coverage`, thư mục IDE, `.env` và các biến thể `.env.*.local`.

### `README.md`

Trách nhiệm của service, lý do chọn PostgreSQL và Redis, bảng API, biến môi trường, cách chạy local, migration và test với PostgreSQL thật.

## 6. Khởi động

- `src/main.ts`: như todo, khác ở chỗ không có `dns.setServers` (auth không dùng Mongo), không bật CORS và cổng mặc định là 4000.
- `src/app.module.ts`: như todo, module nghiệp vụ là `AuthModule`. Redis và RabbitMQ không import ở đây mà do `AuthModule` import.
- `src/core/core.module.ts`: như todo nhưng không có `StructuredLoggerService`.

## 7. `src/database/`: lớp PostgreSQL

### `database.module.ts`

- `TypeOrmModule.forRootAsync({ useFactory: authDatabaseOptions })`: mở kết nối với cấu hình từ `database.options.ts`.
- `@Global()` và export `TypeOrmModule`: mọi module tiêm được `DataSource` mà không phải import lại.

### `database.options.ts`

`authDatabaseOptions()` dựng cấu hình kết nối từ biến môi trường `AUTH_DB_*`. Cùng một hàm dùng cho ứng dụng và cho CLI migration, nên hai bên không lệch nhau.

| Tuỳ chọn | Giá trị | Vì sao |
| --- | --- | --- |
| `host`, `port` | `AUTH_DB_HOST` (mặc định `127.0.0.1`), `AUTH_DB_PORT` (mặc định 5432) | Cổng phải là số nguyên dương, sai thì báo lỗi ngay. |
| `username`, `password`, `database` | `AUTH_DB_USER`, `AUTH_DB_PASSWORD`, `AUTH_DB_NAME` | Bắt buộc; thiếu thì dừng với thông báo nêu đúng tên biến. |
| `entities` | `[CredentialEntity]` | Liệt kê tường minh thay vì quét thư mục. |
| `migrations` | Hai class migration | Liệt kê tường minh, thứ tự theo số trong tên. |
| `migrationsRun` | `true` trừ khi `AUTH_DB_RUN_MIGRATIONS=false` | Schema luôn khớp code lúc khởi động. Tắt khi chạy nhiều bản cùng lúc và migrate bằng tay. |
| `migrationsTableName` | `auth_migrations` | Bảng ghi migration nào đã chạy; mỗi service một tên riêng. |
| `migrationsTransactionMode` | `all` | Mọi migration của một lần chạy nằm trong một transaction: lỗi giữa chừng thì huỷ hết, không để schema dở dang. |
| `synchronize` | `false` | Không cho TypeORM tự sửa bảng theo entity, vì việc đó có thể xoá cột cùng dữ liệu. Mọi thay đổi đi qua migration. |
| `retryAttempts`, `retryDelay` | 10 lần, 3 giây | Chờ PostgreSQL khởi động tới khoảng 30 giây thay vì thoát ngay. |
| `poolSize` | 10 | Mỗi request chỉ chạy vài câu ngắn; 10 kết nối đủ tải và chừa chỗ cho bản thứ hai, migration và `psql`. |
| `connectTimeoutMS` | 5 giây | Driver `pg` mặc định chờ kết nối vô hạn; database không tới được thì báo lỗi sau 5 giây. |
| `extra.idleTimeoutMillis` | 30 giây | Kết nối rảnh quá lâu được trả lại cho PostgreSQL. |
| `extra.statement_timeout`, `extra.idle_in_transaction_session_timeout` | 15 giây | Câu lệnh treo hoặc transaction mở mà bỏ quên không giữ kết nối của pool mãi. |
| `ssl` | `{ rejectUnauthorized: true }` khi `AUTH_DB_SSL=true` | Bật SSL thì luôn kiểm tra chứng chỉ server, không chấp nhận chứng chỉ giả. |

### `data-source.ts`

File cho CLI TypeORM (`npm run migration:*`). Nạp `../.env` rồi `.env` bằng `dotenv` theo cùng thứ tự với ứng dụng (file đầu thắng, biến môi trường thật thắng cả hai), rồi export `new DataSource(authDatabaseOptions())`. Ứng dụng không dùng file này.

### `entities/credential.entity.ts`

`CredentialEntity` ánh xạ bảng `credentials`:

| Thuộc tính | Cột | Kiểu và luật |
| --- | --- | --- |
| `id` | `id` | Khoá chính, chuỗi 24 ký tự hex dạng ObjectId (cột trong DB có kiểu `object_id`). |
| `email` | `email` | `text`, `UNIQUE`. |
| `passwordHash` | `password_hash` | `text`, chuỗi bcrypt. |
| `role` | `role` | `text`, mặc định `user`; `@Check('credentials_role_check', ...)` chỉ cho `admin` hoặc `user`. |
| `createdAt` | `created_at` | `timestamptz`, TypeORM điền khi thêm dòng. |
| `updatedAt` | `updated_at` | `timestamptz`, TypeORM cập nhật khi sửa. |

Entity khai báo lại ràng buộc mà migration đã tạo, đúng tên (`credentials_role_check`). Nhờ vậy lệnh sinh migration của TypeORM chạy trên database đã migrate không thấy khác biệt, và migration sinh ra sau này không âm thầm xoá ràng buộc.

### `migrations/1797000000000-initial-auth-schema.ts`

- Tạo `DOMAIN object_id` (text đúng 24 ký tự hex), bảng `credentials`, bảng `auth_outbox_events` cùng hai index một phần của nó, rồi xoá bảng `schema_migrations` của bộ chạy SQL cũ.
- Mọi câu dùng `IF NOT EXISTS` hoặc bỏ qua lỗi "đã tồn tại", vì database local cũ đã được bộ chạy SQL trước TypeORM tạo đúng schema này; nhờ vậy khởi động trên database cũ không báo lỗi.
- `down` xoá hai bảng và domain.

### `migrations/1797000001000-remove-profile-outbox.ts`

- Bỏ cơ chế chép hồ sơ sang User qua outbox: xoá bảng `auth_outbox_events` và hai cột `sync_version`, `sync_username` của `credentials`. Từ đây User giữ username, Auth giữ email và vai trò, Gateway ghép khi cần.
- `down` chỉ dựng lại cấu trúc; các sự kiện outbox cũ không khôi phục được.

### `mongo-shape.ts`

Giúp dữ liệu PostgreSQL giữ đúng hình dạng JSON của thời còn dùng MongoDB, vì client và các service khác đang đọc hình dạng đó.

- `newObjectId()`: id mới gồm 4 byte thời gian và 8 byte ngẫu nhiên, viết thành 24 ký tự hex. Giữ dạng ObjectId vì id tài khoản là `userId` ở mọi service khác (các service Mongo kiểm tra id bằng `isValidObjectId`), và id vẫn tăng dần theo thời gian.
- `asObjectId(value)`: trả id viết thường nếu đúng 24 ký tự hex, ngược lại `null`. Repository dùng để id sai định dạng chỉ đơn giản là "không tìm thấy", thay vì lỗi kiểu dữ liệu từ PostgreSQL.
- `compact(row)`: bỏ các trường `null`, giống document Mongo cũ (trường chưa đặt thì vắng mặt). Kiểu `Complete<T>` bắt người gọi liệt kê đủ mọi trường, nên thêm cột mới mà quên ánh xạ là lỗi biên dịch.

## 8. `src/common/`: điểm khác todo

Giống hệt todo: `decorators/access.decorator.ts`, `errors/app.exception.ts`, `filters/global-exception.filter.ts`, `guards/roles.guard.ts`, `interfaces/*`, `middleware/request-id.middleware.ts`, `utils/error.util.ts`. `logging/logger.ts` chỉ khác tên service (`auth`, ngữ cảnh `Auth`).

### `config/jwt-secret.ts`

- `requireJwtSecret(value)`: `JWT_SECRET` phải có, dài tối thiểu 32 byte và không phải giá trị mẫu đã biết; không thì ném lỗi khi khởi động.
- `createJwtKey(value)`: biến secret thành `KeyObject` của Node để `JwtModule` dùng.

### `enums/role.enum.ts`

- `Role`: chỉ `admin` và `user`, khớp ràng buộc `CHECK` của bảng. `ROLES` là danh sách các giá trị đó.
- `normalizeRole(role)`: `admin` (không phân biệt hoa thường, bỏ khoảng trắng) giữ nguyên, mọi giá trị khác thành `user`. Dữ liệu cũ có vai trò ngoài hợp đồng mới vẫn đọc được mà không lỗi.

### `errors/error-codes.ts`

| Mã | HTTP | Khi nào |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | Route cần đăng nhập mà thiếu `x-user-payload`. |
| `AUTH_PAYLOAD_INVALID` | 401 | Payload không đọc được hoặc thiếu `_id`. |
| `ROLE_FORBIDDEN` | 403 | Route admin mà người gọi không phải admin. |
| `EMAIL_TAKEN` | 409 | Đăng ký hoặc đổi sang email đã có người dùng. |
| `LOGIN_INVALID` | 400 | Sai email hoặc sai mật khẩu (cùng một mã cho cả hai). |
| `OTP_RESEND_TOO_SOON` | 429 | Xin mã mới trong vòng 60 giây. |
| `OTP_TOO_MANY_ATTEMPTS` | 429 | Đã nhập sai 5 lần; phải xin mã mới. |
| `OTP_INVALID` | 400 | Mã sai hoặc đã hết hạn. |
| `GOOGLE_TOKEN_INVALID` | 400 | Google từ chối ID token (lý do chỉ ghi log). |
| `GOOGLE_EMAIL_UNVERIFIED` | 400 | Tài khoản Google không có email đã xác minh. |
| `TOKEN_MISSING` | 401 | Introspect thiếu header `Authorization: Bearer`. |
| `TOKEN_INVALID` | 401 | JWT sai chữ ký, hết hạn, thiếu `user`, hoặc là refresh token. |
| `REFRESH_TOKEN_INVALID` | 401 | Refresh token sai, hết hạn hoặc không phải refresh token. |
| `REFRESH_TOKEN_REVOKED` | 401 | Refresh token đã bị thay (đã dùng rồi, hoặc đã đăng nhập lại ở nơi khác). |
| `ACCOUNT_DELETED` | 401 | Token hợp lệ nhưng tài khoản đã bị xoá. Gateway chuyển nguyên mã này cho client. |
| `ACCOUNT_NOT_FOUND` | 404 | Không có tài khoản: admin xem, xoá, đổi vai trò; hoặc xác minh OTP đúng mà tài khoản vừa bị xoá. |
| `ROLE_INVALID` | 400 | Vai trò ngoài `admin`/`user`; câu thông báo nhận `{ role }`. |

### `security/gateway-signature.service.ts`

Biến thể của bản trong todo:

- Secret là `AUTH_INTERNAL_SECRET`, để trống thì dùng `JWT_SECRET`.
- Không chặn phát lại (không có `ReplayWindow`).
- Timestamp được chấp nhận khi lệch không quá `AUTH_SIGNATURE_MAX_AGE_MS` về cả hai phía (todo tách riêng 30 giây cho phía tương lai).
- Chuỗi ký giống todo: `timestamp.requestId.payload.METHOD:path`.

### `utils/authenticated-user.util.ts`

Như todo, thêm `requireUserPayload(encoded)`: giải mã header `x-user-payload`, thiếu thì `AUTH_REQUIRED`, hỏng thì `AUTH_PAYLOAD_INVALID`. Các route `me` của `CredentialService` đọc người dùng bằng hàm này.

### `utils/in-flight-reads.ts`

- `InFlightReads<T>.run(key, read)`: các lượt đọc cùng key chạy đồng thời dùng chung một Promise; `ttlMs > 0` thì giữ kết quả thêm `ttlMs` mili giây, tối đa `maxEntries` (mặc định 10 000) key, đầy thì bỏ key cũ nhất.
- `invalidate(key)`: bỏ lượt đọc đang chạy và kết quả đã giữ của key đó. Lượt đọc cũ xong sau đó không được ghi vào cache và không xoá lượt đọc mới của cùng key.
- Đo thời gian bằng `performance.now()` (đồng hồ chỉ tăng), nên chỉnh giờ hệ thống không làm cache sống sai.
- Lượt đọc lỗi không được giữ. TTL chỉ đúng khi chạy một bản Auth.

## 9. `src/modules/redis/` và `src/modules/rabbitmq/`

### `redis/redis.module.ts`, `redis/redis.service.ts`

- `RedisModule` cung cấp và export `RedisService`.
- `onModuleInit` tạo client từ `REDIS_URL` với giao thức RESP2, timeout kết nối và timeout mỗi lệnh 3 giây, ghi log khi Redis báo lỗi; `onModuleDestroy` ngắt kết nối.
- `set(key, value, ttlSeconds?)`, `get(key)`, `del(key)`.
- `rotate(key, expected, replacement, ttl)`: Lua script "nếu giá trị hiện tại bằng `expected` thì ghi `replacement` kèm TTL, trả 1; không thì trả 0". Dùng để xoay refresh token: hai request làm mới cùng lúc với cùng token thì chỉ một request thắng.
- `incrementWithExpiry(key, ttl)`: Lua script tăng bộ đếm và đặt TTL ở lần tăng đầu tiên. Gộp làm một để không bao giờ có bộ đếm không có hạn (nếu `INCR` xong mà `EXPIRE` lỗi).

Key Redis của auth:

| Key | Giá trị | TTL |
| --- | --- | --- |
| `login_otp:<email>` | Mã OTP | 5 phút |
| `otp:ratelimit:<email>` | `1` | 60 giây |
| `otp_attempts:<email>` | Số lần nhập sai | 5 phút từ lần sai đầu |
| `refresh_token:<userId>` | `jti` của refresh token đang dùng | 30 ngày |

### `rabbitmq/rabbitmq.module.ts`, `rabbitmq/rabbitmq.service.ts`

- `RabbitMQModule` cung cấp và export `RabbitMQService`.
- `onModuleInit` bắt đầu kết nối ở nền, không chặn khởi động. Kết nối lỗi thì thử lại sau 1, 2, 4, 8, rồi 15 giây mỗi lần; kết nối hoặc channel bị đóng thì tự kết nối lại; ứng dụng đang tắt thì dừng.
- Biến môi trường: máy `Rabbitmq_Host`; người dùng `RABBITMQ_USER` hoặc `Rabbitmq_Username`; mật khẩu `RABBITMQ_PASSWORD` hoặc `Rabbitmq_Password`; cổng `RABBITMQ_AMQP_HOST_PORT` hoặc `Rabbitmq_Port`. Thiếu thì dùng `localhost`, `guest`, `guest`, 5672.
- `publish(queue, message, requestId?)`:
  - Chưa kết nối thì ném lỗi ngay (client nhận 500).
  - `assertQueue(queue, { durable: true })`: tạo queue nếu chưa có; queue bền, RabbitMQ khởi động lại không mất.
  - Gửi JSON với `persistent: true` (message ghi xuống đĩa), `messageId` ngẫu nhiên và header `x-request-id` nếu hợp lệ, để log của Mail nối được với request gốc.
  - Dùng confirm channel: chỉ coi là gửi xong khi RabbitMQ xác nhận. `mandatory: true` và sự kiện `return` biến message không vào được queue nào thành lỗi. Quá 10 giây không có xác nhận cũng là lỗi.
- `onModuleDestroy` đóng channel và kết nối.
- `isReady()` hiện không nơi nào gọi.

## 10. `src/modules/health/`

Chỉ có liveness: `GET /health` và `GET /health/live` trả `{ status: 'ok', service: 'auth' }`. Auth không có `/health/ready`; Compose kiểm tra `/health`.

## 11. `src/modules/auth/`: nghiệp vụ

### `auth.module.ts`

- `JwtModule.registerAsync`: khoá từ `createJwtKey(JWT_SECRET)`, ký bằng HS256 với hạn mặc định 7 ngày, và chỉ chấp nhận HS256 khi kiểm tra (chặn token khai thuật toán khác).
- Import `RedisModule`, `RabbitMQModule`. Controller `AuthController`; provider `AuthService`, `CredentialRepository`, `CredentialService`.

### `auth.controller.ts`

`@Controller('api/auth')` và `@UseGuards(RolesGuard)` cho cả class; guard chỉ chặn route có `@Authenticated()` hoặc `@Roles()`.

| Route | Quyền | Gọi |
| --- | --- | --- |
| `POST /api/auth/register` | công khai | `AuthService.register` (trả 201) |
| `POST /api/auth/login` | công khai | `AuthService.login`, kèm `x-request-id` để gắn vào message OTP |
| `POST /api/auth/verify` | công khai | `AuthService.verifyOtp` |
| `POST /api/auth/introspect` | công khai, Gateway gọi | `AuthService.validateToken`; thiếu `Bearer` thì `TOKEN_MISSING` |
| `PATCH /api/auth/users/:id/role` | admin | `CredentialService.updateUserRole` |
| `POST /api/auth/refresh` | công khai | `AuthService.refreshToken` |
| `POST /api/auth/login-google` | công khai | `AuthService.loginWithGoogle` |
| `GET /api/auth/me` | đăng nhập | `CredentialService.getMyProfile` |
| `PATCH /api/auth/me/email` | đăng nhập | `CredentialService.updateMyEmail` |
| `DELETE /api/auth/me` | đăng nhập | `CredentialService.deleteMyAccount` |
| `GET /api/auth/users` | admin | `CredentialService.listUsersByAdmin` |
| `GET /api/auth/users/:userId` | admin | `CredentialService.getUserProfileByAdmin` |
| `DELETE /api/auth/users/:userId` | admin | `CredentialService.deleteUserByAdmin` |

- Trừ `register` (201), các route `POST` trả 200 nhờ `@HttpCode(HttpStatus.OK)`.
- Các route `me` truyền thẳng header `x-user-payload` cho service, service tự giải mã bằng `requireUserPayload`.
- `login-google` (`{ token }`) và `me/email` (`{ email }`) nhận body không qua DTO nên Auth không kiểm tra định dạng. Gateway đã kiểm tra hai body này bằng `LoginGoogleDto` và `UpdateEmailDto` của nó, nên chỉ request gọi thẳng Auth mới lọt (ví dụ thiếu `email` thì lỗi 500).

### `auth.service.ts`: `AuthService`

Đăng ký, đăng nhập, token. Nhận `CredentialRepository`, `JwtService`, `RedisService`, `RabbitMQService`, `ConfigService`, `CredentialService`.

- `register(dto)`: email đã có thì `EMAIL_TAKEN`; băm mật khẩu bằng bcrypt (cost 10); tạo tài khoản vai trò `user`; trả `{ message, userId }`.
- `login(dto, requestId)`: xem luồng ở mục 2. Mã OTP sinh bằng `randomInt` của `node:crypto` (ngẫu nhiên an toàn cho mật mã).
- `verifyOtp(dto)`: xem luồng ở mục 2. Đủ 5 lần sai thì chặn ngay từ đầu, không so mã nữa.
- `validateToken(token)`: xem Introspection ở mục 2. Trả kết quả `{ valid: false, code }` thay vì ném lỗi, controller ném `AppException(code)`.
- `refreshToken(refreshToken)`: token phải là refresh token hợp lệ có `sub` và `jti`; tài khoản không còn thì xoá key refresh và trả `ACCOUNT_DELETED`; còn thì cấp phiên mới và xoay `jti`.
- `loginWithGoogle(token)`: thiếu `GOOGLE_WEB_CLIENT_ID` thì lỗi 500. Email Google được đổi sang chữ thường. Tên lấy `name`, rồi `given_name`, rồi phần trước `@`.
- `verifyJwt(token)`: `null` khi chữ ký sai, token hết hạn hoặc chưa tới hạn.
- `verifyGoogleIdToken(token, audience)`: client Google có timeout 4 giây và không tự thử lại; Google từ chối thì ghi log cảnh báo và trả `GOOGLE_TOKEN_INVALID`.
- `issueSessionTokens(cred, currentRefreshTokenId?)`:
  - Access token: `{ user: { _id, email, role }, tokenType: 'access' }`, hạn 7 ngày.
  - Refresh token: `{ sub: userId, jti: uuid, tokenType: 'refresh' }`, hạn 30 ngày.
  - Có `currentRefreshTokenId` (đang làm mới) thì `rotate`, thua cuộc đua thì `REFRESH_TOKEN_REVOKED`; không có (đăng nhập mới) thì ghi đè.
  - Trả `{ token, refreshToken, user }`. Token không mang `username`.

### `credential.service.ts`: `CredentialService`

Bản ghi tài khoản: email, mật khẩu, vai trò, danh bạ admin.

- Constructor đọc `AUTH_IDENTITY_CACHE_TTL_MS`: số nguyên 0–5000, sai thì không khởi động. Giá trị khác 0 chỉ nên bật khi chạy một bản Auth.
- `findIdentity(userId)`: đọc danh tính cho introspect qua `InFlightReads`, nên nhiều request cùng người dùng đến cùng lúc chỉ tốn một lượt đọc PostgreSQL.
- `create(email, passwordHash)`: tạo tài khoản vai trò `user`.
- `updateUserRole(userId, role)`: vai trò phải thuộc `ROLES` (`ROLE_INVALID`); ghi qua `changeCredential`.
- `getMyProfile`, `getUserProfileByAdmin`: trả `{ _id, email, role }`; không có thì `ACCOUNT_NOT_FOUND`.
- `updateMyEmail`: email đã thuộc người khác thì `EMAIL_TAKEN`; ghi qua `changeCredential`.
- `deleteMyAccount`, `deleteUserByAdmin`: xoá tài khoản trước rồi mới xoá key refresh token. Gateway xoá hồ sơ bên User sau khi bước này thành công.
- `listUsersByAdmin()`: `{ users: [{ _id, email, role }] }`, sắp theo email; Gateway ghép với username bên User.
- `changeCredential(userId, write)`: bỏ cache danh tính của người đó trước khi ghi, và bỏ thêm lần nữa sau khi ghi (kể cả khi lỗi), để lượt đọc chạy song song không đưa danh tính cũ trở lại cache. Ghi không trúng dòng nào thì `ACCOUNT_NOT_FOUND`.

### `credential.repository.ts`: `CredentialRepository`

Mọi truy vấn bảng `credentials`. Tiêm `DataSource` và dùng `getRepository(CredentialEntity)`.

- `CredentialRow`: một tài khoản theo hình dạng JSON cũ (`_id`, `email`, `passwordHash`, `role`, `createdAt`, `updatedAt`), tạo bằng `toRow()` qua `compact`. `CredentialIdentity`: chỉ `_id`, `email`, `role`.
- `findByEmail(email)`: so khớp sau khi cắt khoảng trắng; có phân biệt hoa thường.
- `findById(id)`: id sai định dạng trả `null` mà không truy vấn.
- `findIdentity(id)`: đường nóng của introspect, chỉ chọn ba cột theo khoá chính.
- `listIdentities()`: mọi tài khoản, sắp theo email. Chưa phân trang vì cả công ty là một danh sách, giống danh bạ của User.
- `isEmailTakenByOther(email, userId)`: có tài khoản khác dùng email này không.
- `create(data)`: sinh id bằng `newObjectId()` rồi `insert`.
- `update(id, changes)`: `UPDATE` rồi đọc lại dòng; không trúng dòng nào thì `null`.
- `delete(id)`: `false` nếu không có gì để xoá.

Kiểm tra email trùng trước khi ghi chỉ để trả lỗi dễ hiểu; người giữ luật thật là ràng buộc `UNIQUE`. Hai request cùng email chạy song song thì `UNIQUE` chặn request thứ hai, và request đó nhận 500 thay vì `EMAIL_TAKEN`.

### `refresh-token-key.ts`

`refreshTokenKey(userId)` trả `refresh_token:<userId>`. Tách riêng vì cả `AuthService` (cấp, xoay) và `CredentialService` (xoá khi xoá tài khoản) cần cùng một tên key.

### `dto/`

| File, class | Dùng cho | Trường và luật |
| --- | --- | --- |
| `register.dto.ts`, `RegisterDto` | `POST /register` | `email` đúng định dạng email; `password` không rỗng, tối thiểu 6 ký tự. |
| `login.dto.ts`, `LoginDto` | `POST /login` | `email` đúng định dạng; `password` không rỗng. |
| `verify-otp.dto.ts`, `VerifyOtpDto` | `POST /verify` | `email` đúng định dạng; `otp` đúng 6 ký tự. |
| `refresh-token.dto.ts`, `RefreshTokenDto` | `POST /refresh` | `refreshToken` không rỗng và có dạng JWT. |
| `update-user-role.dto.ts`, `UpdateUserRoleDto` | `PATCH /users/:id/role` | `role` được cắt khoảng trắng, đổi chữ thường, rồi phải thuộc `Role`. |

Gateway kiểm tra body bằng DTO riêng trước khi gọi Auth, nên lỗi định dạng thường do Gateway trả. Ở Auth, câu lỗi của các DTO này bắt đầu bằng chữ tiếng Việt nên filter đọc tên trường sai hoặc không đọc được (xem lưu ý ở phần DTO của `todo/FILES.md`): `Email không đúng định dạng` cho ra trường `Email`, `Vai trò không hợp lệ` cho ra trường `Vai`, còn `Mật khẩu ...` và `Mã OTP ...` cho ra `400 BAD_REQUEST` với câu `Bad Request Exception`.

## 12. Test

Chạy `npm test`. Bài với PostgreSQL thật chỉ chạy khi đặt `AUTH_TEST_DATABASE_URL` trỏ tới server cho phép tạo database (ví dụ một container `postgres:17-alpine` tạm); mỗi lần chạy tạo database riêng rồi xoá.

| File | Kiểm tra |
| --- | --- |
| `common/config/jwt-secret.validation.spec.ts` | Từ chối secret thiếu hoặc ngắn; ký và xác minh được token bằng khoá tạo sẵn. |
| `common/enums/role.enum.spec.ts` | `normalizeRole` giữ `admin`, hạ mọi vai trò khác về `user`. |
| `common/errors/app.exception.spec.ts` | Như todo (giống từng byte). |
| `common/filters/global-exception.filter.spec.ts` | Như todo. |
| `common/middleware/request-id.middleware.spec.ts` | Như todo. |
| `common/security/gateway-signature.service.spec.ts` | Chữ ký đúng được nhận và gắn với method/path; từ chối secret yếu và secret mẫu. |
| `common/utils/authenticated-user.util.spec.ts` | Như todo. |
| `common/utils/require-user-payload.spec.ts` | Giải mã payload; thiếu thì `AUTH_REQUIRED`, hỏng thì `AUTH_PAYLOAD_INVALID`. |
| `common/utils/in-flight-reads.spec.ts` | Gộp lượt đọc chồng nhau, không giữ lỗi, `invalidate` không để lượt đọc cũ xoá lượt mới, TTL, giới hạn số key. |
| `modules/auth/auth.controller.security.spec.ts` | Mọi route đi qua `RolesGuard`; route admin bắt buộc vai trò `admin`; `register`, `login`, `verifyOtp` là công khai. |
| `modules/auth/auth.introspection.spec.ts` | Lỗi PostgreSQL ném tiếp chứ không thành token sai; gộp lượt đọc; token hết hạn bị từ chối; đổi vai trò hay xoá tài khoản chặn lượt đọc cũ và xoá cache. |
| `modules/auth/auth.otp-security.spec.ts` | Đếm lần nhập sai, khoá ở lần thứ năm, chặn ngay khi đã quá giới hạn. |
| `modules/auth/auth.refresh-token.spec.ts` | Xoay refresh token sau mỗi lần dùng; token đã bị thay bị từ chối; refresh token không dùng được để gọi API. |
| `modules/auth/credential.service.spec.ts` | Đăng ký, email trùng, đổi email, đổi vai trò và xoá khi không có tài khoản, thứ tự xoá tài khoản rồi thu hồi token, danh bạ admin, đăng nhập Google, lỗi refresh. |
| `modules/auth/credential.integration.spec.ts` | Trên PostgreSQL thật: chạy migration hai lần không lỗi và không còn bảng outbox; email duy nhất; đổi vai trò, xoá; introspect chỉ đọc ba cột; danh bạ theo email. |
| `modules/auth/dto/refresh-token.dto.spec.ts` | Từ chối gửi nhầm trường `token`; nhận refresh token đúng định dạng. |
| `modules/auth/dto/update-user-role.dto.spec.ts` | Chuẩn hoá vai trò trước khi kiểm; từ chối vai trò ngoài hợp đồng. |
| `modules/rabbitmq/rabbitmq.service.spec.ts` | Chờ xác nhận của RabbitMQ; RabbitMQ từ chối, message không vào được queue, hoặc chưa kết nối thì `publish` báo lỗi. |

## 13. Khi đổi cấu trúc bảng

1. Viết migration mới trong `src/database/migrations/` (tên bắt đầu bằng timestamp lớn hơn file cuối), có cả `up` và `down`, rồi thêm class vào `migrations` trong `database.options.ts`.
2. Sửa entity cho khớp, khai báo mọi ràng buộc mà migration tạo với đúng tên của chúng.
3. Kiểm tra không lệch: trên database đã migrate, `npm run build` rồi `npx typeorm migration:generate /tmp/drift -d dist/database/data-source.js --dr` phải báo "No changes in database schema were found".
4. Cập nhật `CredentialRow`, `toRow()` và test integration; chạy với `AUTH_TEST_DATABASE_URL`.
5. Workschedule và payment chép lớp database theo auth: đổi file chung ở đây thì đổi theo ở hai repo đó.
