# API mimarisi

API'nin tasarım gerekçeleri: seçilen yaklaşımlar, reddedilen alternatifler ve
bilinen riskler. Güncel endpoint ve event sözleşmesi için
[`CONTRACT.md`](../CONTRACT.md) esas alınır; ikisi çelişirse o geçerlidir.

## 0. Kapsam ve varsayımlar

- **Tek organizasyon**: uygulama tek şirket içindir ve tek `Organization` satırıyla çalışır. Şema birden fazla organizasyona izin verir, ama arayüzü ve akışı yoktur.
- **Departmanlar düz listedir**, iç içe departman yoktur.
- **Grup DM**: `Channel.type='dm'` kanalları 2'den fazla üyeye sahip olabilir; ayrı bir `group_dm` tipi yoktur.
- **Mobil push**: API yalnızca `notification:new` socket event'ini ve kalıcı `Notification` satırını sağlar. Expo push token kaydı yoktur.
- **API container'da çalışmaz**: `docker-compose.yml` yalnızca Postgres ve MinIO'yu başlatır, API host makinede çalışır. Bu yüzden `MINIO_INTERNAL_ENDPOINT` varsayılanı `localhost`'tur; `MINIO_PUBLIC_ENDPOINT` ise istemcilerin erişebildiği adrestir.
- **Express 5** path-to-regexp v8 kullanır: `app.get('*')` yerine `/*splat` gibi adlandırılmış wildcard gerekir. Async handler'lardaki hatalar kendiliğinden error middleware'e düşer.

---

## 1. Seçilen yaklaşım ve reddedilen alternatifler

### 1.1 Migration stratejisi: sequelize-cli migration dosyaları (reddedilen: `sequelize.sync({alter:true})`)
Tüm istemciler ortak bir DB şemasına dayanıyor; `sync({alter:true})` mevcut veritabanında sessizce kolon silip tip değiştirebilir, rollback yok, hangi değişikliğin ne zaman geldiği izlenemiyor. Migration dosyaları CommonJS, modeller TypeScript'tir; `sequelize-cli` migration'ları derleme adımı olmadan yükler.

### 1.2 Dosya yükleme: API üzerinden proxy upload + presigned GET download (reddedilen: uçtan uca presigned PUT/GET)
Tam presigned akış (client doğrudan MinIO'ya PUT eder) API'yi dosya trafiğinden kurtarır, ama uygulamaya farklı bilgisayarlardan da bağlanılıyor. Bu durumda client makinelerinin API'nin `host:3000` portuna ek olarak MinIO'nun `host:9000` portuna da doğrudan yazma erişimi olması gerekir. Bunun yerine: **upload multer ile API'ye gelir, API sunucu tarafında MinIO'ya `putObject` yapar** (client'lar MinIO'ya hiç yazmaz). **Download ise presigned GET URL** ile yapılır.

### 1.3 Refresh token: hibrit JWT + DB kaydı (reddedilen: saf stateless JWT refresh, reddedilen: httpOnly-cookie-only)
Saf stateless JWT refresh token iptal edilemez. Refresh token hem JWT olarak imzalanır hem de DB'de (`RefreshToken` tablosu, hash'lenmiş halde) tutulur — rotation + reuse-detection mümkün olsun diye. Saklama yeri: **httpOnly cookie DEĞİL**, response body'de JSON olarak döner — web, Electron ve Expo mobil aynı sözleşmeyi (`Authorization: Bearer`) paylaşır.

### 1.4 Dosya/attachment ilişkisi: polymorphic `FileAttachment` join tablosu (reddedilen: her entity için ayrı join tablosu)
Tek bir `FileAttachment(fileId, attachableType, attachableId)` tablosu — DB seviyesinde FK zorlanamaz (kabul edilen kısıtlama) ama tek bir `FileService.attach()` fonksiyonu her yerde tekrar kullanılabiliyor.

### 1.5 Pagination: iki farklı standart, kasıtlı (reddedilen: tek tip offset pagination her yerde)
Liste ekranları (kullanıcı/ticket/izin/kanal) → **offset tabanlı** (`?page&pageSize&sort&order&q`). Mesaj geçmişi → **cursor/keyset tabanlı** (`?before=<messageId>&limit=`).

### 1.6 Logger: pino (reddedilen: winston, reddedilen: çıplak console.log)
"Hassas veri loglanmıyor" gereksinimi pino'nun yerleşik `redact` özelliğiyle karşılanıyor (`password`, `passwordHash`, `authorization`, `refreshToken` path'leri config'de bir kere tanımlanır).

---

## 2. Sequelize veri modeli

Tüm PK'ler `UUID` (`DataTypes.UUIDV4`). Tüm tarih alanları Sequelize `createdAt/updatedAt` otomatik. `User`, `Channel`, `Message`, `LeaveRequest`, `Ticket` üzerinde **`paranoid: true`** (soft delete).

| Model | Alanlar | İlişkiler |
|---|---|---|
| **Organization** | id, name, slug (unique) | hasMany Department, hasMany Channel |
| **Department** | id, organizationId FK, name | belongsTo Organization, hasMany User |
| **User** | id, email (unique, partial index `WHERE deleted_at IS NULL`), passwordHash, firstName, lastName, role ENUM(employee,developer,sales,hr,admin), departmentId FK (nullable), status ENUM(active,suspended,pending), avatarFileId FK→File (nullable), lastSeenAt (nullable) | belongsTo Department, hasMany RefreshToken, hasMany Message (as sender), belongsToMany Channel through ChannelMember |
| **RefreshToken** | id, userId FK, tokenHash, familyId, expiresAt, revokedAt (nullable), replacedByTokenId FK→self (nullable), userAgent, ip | belongsTo User |
| **Channel** | id, organizationId FK, name (nullable — DM'de null/opsiyonel), type ENUM(public,private,dm), departmentId FK (nullable), createdBy FK→User, isArchived boolean | belongsToMany User through ChannelMember, hasMany Message |
| **ChannelMember** | id, channelId FK, userId FK, channelRole ENUM(member,admin), lastReadMessageId FK (nullable), lastReadAt (nullable), joinedAt — unique(channelId,userId) | belongsTo Channel, belongsTo User |
| **Message** | id, channelId FK, senderId FK→User, body (text, nullable), type ENUM(text,system), replyToMessageId FK→self (nullable), editedAt (nullable) | belongsTo Channel, belongsTo User (sender), hasMany FileAttachment (via attachableType='message') |
| **File** | id, storageKey, originalName, mimeType, sizeBytes, uploadedById FK→User, thumbnailKey (nullable), status ENUM(uploading,ready,failed) | belongsTo User (uploadedBy) |
| **FileAttachment** | id, fileId FK→File, attachableType ENUM(message,ticket,leave_request,meeting,user_avatar), attachableId UUID — index(attachableType,attachableId) | belongsTo File |
| **LeaveRequest** | id, userId FK, type ENUM(annual,sick,unpaid,other), startDate, endDate, reason, status ENUM(pending,manager_approved,approved,rejected,cancelled), reviewedById FK→User (nullable), reviewedAt, reviewNote | belongsTo User (requester), belongsTo User (reviewer) |
| **Ticket** | id, title, description, status ENUM(open,in_progress,resolved,closed), priority ENUM(low,medium,high,urgent), createdById FK→User, assignedToId FK→User (nullable), departmentId FK (nullable) | belongsTo User x2 |
| **Meeting** | id, title, description, organizerId FK→User, startTime, endTime, location, channelId FK (nullable) | belongsTo User, hasMany MeetingParticipant |
| **MeetingParticipant** | id, meetingId FK, userId FK, rsvpStatus ENUM(invited,accepted,declined,tentative) — unique(meetingId,userId) | belongsTo Meeting, belongsTo User |
| **Notification** | id, userId FK (alıcı), type varchar, payload JSONB, isRead boolean default false | belongsTo User |

TS tarafında model tanımı: `class User extends Model<InferAttributes<User>, InferCreationAttributes<User>>` + `declare` alanlar + `.init()` — Sequelize 6.37 bunu native destekliyor, ek `sequelize-typescript` paketine gerek yok.

---

## 3. JWT auth akışı

- **Access token**: HS256, `JWT_ACCESS_SECRET`, ömür **15 dakika**, payload `{ sub: userId, role, orgId }`.
- **Refresh token**: HS256, ayrı secret `JWT_REFRESH_SECRET`, ömür **7 gün**, payload `{ sub: userId, familyId, jti }` (`jti` = `RefreshToken.id`).
- **Rotation + reuse detection akışı** (`POST /api/v1/auth/refresh`):
  1. JWT imza+exp doğrula.
  2. `RefreshToken` kaydını `jti`'den bul; `revokedAt` null mu, hash eşleşiyor mu kontrol et.
  3. Eğer kayıt zaten `replacedByTokenId` set edilmişse (daha önce kullanılmış) → çalıntı token tekrar kullanımı algılandı → aynı `familyId`'ye sahip tüm token'lar iptal edilir → 401, kullanıcı yeniden login olmaya zorlanır.
  4. Aksi halde: mevcut kayıt revoke edilir, aynı `familyId` ile yeni kayıt oluşturulur, yeni access+refresh çifti dönülür.
- **Saklama yeri**: Access + refresh token'lar **response body'de JSON** olarak dönülür (cookie değil).
- **Middleware yapısı**:
  - `middleware/authenticate.ts` — `Authorization` header'dan access token doğrular, `req.user = {id, role, orgId}` set eder.
  - `middleware/authorize.ts` — `authorize('admin','hr')` factory, kaba RBAC kontrol.
  - Kaynak-seviyeli yetkilendirme `services/authz.service.ts` içinde `assertChannelMember(userId, channelId)` gibi helper fonksiyonlar olarak.
- **RBAC rolleri**: `employee | developer | sales | hr | admin`. Örnek matris: LeaveRequest onayı → sadece `hr`/`admin`; Ticket kapatma → atanan kişi veya `admin`; kanal yönetimi → kanal-seviyeli `channelRole=admin` veya global `admin`.
- **Şifre hash**: bcrypt, `BCRYPT_ROUNDS` env (varsayılan 12).
- **Rate limiting**: `/auth/login`, `/auth/register` üzerinde sıkı limit (örn. 10 istek/dk/IP), genel API'de daha gevşek global limit.

---

## 4. Socket.IO olay sözleşmesi

**Bağlantı/auth**: `io(url, { auth: { token: accessToken } })` → sunucu `io.use()` middleware'inde aynı `token.service.ts` ile doğrular, `socket.data.user` set eder, geçersizse bağlantıyı reddeder. **Bilinen kısıtlama**: access token 15 dk'da bir dolduğu için soket bu sürede kopar; client'ların token yenileyip yeniden bağlanması gerekir.

**Odalar**: bağlantıda otomatik `user:{userId}` odasına + üye olunan her `channel:{channelId}` odasına katılım.

| Yön | Event | Payload |
|---|---|---|
| C→S | `channel:join` | `{ channelId }` (ack) |
| C→S | `channel:leave` | `{ channelId }` |
| C→S | `message:send` | `{ channelId, body, replyToMessageId?, tempId? }` (ack: `{success, data}`) |
| C→S | `message:read` | `{ channelId, lastReadMessageId }` |
| C→S | `typing:start` / `typing:stop` | `{ channelId }` |
| S→C | `message:new` | `{ message, tempId? }` → `channel:{id}` odasına |
| S→C | `message:updated` / `message:deleted` | `{ message }` / `{ messageId, channelId }` |
| S→C | `message:read` | `{ channelId, userId, lastReadMessageId, readAt }` |
| S→C | `typing` | `{ channelId, userId, isTyping }` (gönderen hariç broadcast) |
| S→C | `presence:update` | `{ userId, status, lastSeenAt }` |
| S→C | `notification:new` | `{ notification }` → `user:{id}` odasına |

Client-initiated event'ler **ack callback** ile cevap alır (`{success, data|error}`); global `error` event'i sadece bağlantı/auth seviyesi hatalara ayrılır.

**Presence**: bellek-içi `Map<userId, Set<socketId>>`, tek process (Redis adapter yok; birden fazla API instance'ı desteklenmez). Son soket kopunca kısa bir gecikmeyle (5-10sn) offline işaretlenir, `User.lastSeenAt` güncellenir.

**Mesaj yaratma tekilleştirmesi**: hem `message:send` socket event'i hem `POST /channels/:id/messages` REST endpoint'i aynı `services/message.service.ts::createMessage()` fonksiyonunu çağırır.

---

## 5. Dosya yükleme/indirme akışı

1. **Upload**: `multer` (memory storage, boyut limiti env'den `MAX_UPLOAD_SIZE_MB`) → mime/boyut doğrulama (magic-byte kontrolü için `file-type` paketi) → `storage.service.ts` MinIO'ya `putObject` (`uploads/{userId}/{fileId}/{filename}` key'i) → resim tipiyse `sharp` ile senkron thumbnail üretimi (256x256 webp) → `File` satırı DB'ye yazılır.
2. **Download**: `GET /files/:id` — önce yetkilendirme (`authz.service`), sonra MinIO `presignedGetObject` ile kısa ömürlü URL (`SIGNED_URL_EXPIRY_SECONDS`, örn. 15dk) üretilip JSON içinde dönülür (`{url}`).
3. **Kova (bucket)**: tek bucket, env'den `MINIO_BUCKET`, API başlangıcında `bucketExists`/`makeBucket` idempotent kontrolü.

**Kritik risk**: presigned URL'in host'u MinIO client'ın `endPoint` config'ine göre üretilir. **İç bağlantı endpoint'i (`MINIO_INTERNAL_ENDPOINT=localhost:9000`) ile presigned URL'lerin kullanacağı dışa-açık endpoint (`MINIO_PUBLIC_ENDPOINT`, örn. LAN IP) ayrı env değişkenleri olmalı.**

---

## 6. `api/src/` klasör yapısı

```
server.ts        HTTP + Socket.IO başlangıcı, graceful shutdown
app.ts           Express uygulaması: middleware zinciri, route mount, error handler
config/          Ortam değişkenleri (fail-fast doğrulama), Sequelize ve MinIO istemcileri
database/        sequelize-cli migration ve seeder dosyaları
models/          Sequelize modelleri; ilişkiler index.ts içinde kurulur
middleware/      authenticate, authorize, validate, rateLimit, upload, errorHandler
routes/          /api/v1 altındaki router'lar
controllers/     HTTP katmanı: isteği servise, sonucu yanıt zarfına çevirir
services/        İş kuralları ve yetki kontrolleri (authz.service.ts)
services/ai/     İndeksleme, retrieval ve sağlayıcılar
sockets/         Socket.IO kurulumu, event handler'ları, ortak broadcast fonksiyonları
validators/      express-validator zincirleri
utils/           Logger, hata sınıfları, sabitler, yanıt zarfı
```

---

## 7. Riskler, uç durumlar

**Riskler**
1. **MinIO presigned URL host'u**: `MINIO_PUBLIC_ENDPOINT` istemcilerin erişemediği bir adresse indirmeler çalışmaz. İç ve dış adres bu yüzden ayrıdır (§5).
2. Refresh rotation'da token ailesinin iptali atlanırsa çalınmış token kullanılmaya devam eder; `tests/auth.test.ts` bu akışı kapsar.
3. Socket.IO'nun CORS ayarı Express'ten bağımsızdır; ikisi de `CORS_ORIGIN`'i okur.
4. Soft-delete (`paranoid`) + `User.email` unique index: partial index (`WHERE deleted_at IS NULL`) gerekli, yoksa silinen email'le yeniden kayıt başarısız olur.
5. Polymorphic `FileAttachment`: DB seviyesinde FK yok, hedef kayıt silinince bağlantı satırı kalır. Erişim kontrolü hedefi yeniden yüklediği için silinmiş bir mesaj üzerinden dosyaya erişilemez (`authz.service.ts::canReadAttachment`).
6. Tek-process presence/Socket.IO — yatay ölçeklenmez.
7. Uzun ömürlü soket bağlantısı 15dk'lık access token ile çakışır — client reconnect-with-refresh mantığı yazılmazsa kullanıcılar sessizce "offline" görünür.

**Uç durumlar**
- DM/grup DM kanalı ikilenmesi: aynı anda gelen iki istek aynı kanalı iki kez oluşturabilir; düşük öncelikli, kabul edilen bir risk.
- Multer boyut limiti aşımı: standart hata zarfına eşlenir (`413 UPLOAD_LIMIT_FILE_SIZE`).
- Mesaj düzenleme/silme yetkisi: sadece gönderen + kanal/global admin.
