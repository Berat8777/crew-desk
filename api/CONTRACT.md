# CrewDesk API — CONTRACT.md

> REST ve Socket.IO sözleşmesi. Web, masaüstü ve mobil istemciler bu dosyayı
> esas alır. Tasarım gerekçeleri [`docs/architecture.md`](docs/architecture.md)
> dosyasında; ikisi çelişirse bu dosya geçerlidir.

---

## 0. Genel bakış

- **Base URL**: `http://<host>:3000` (host'ta `npm run dev` ile çalışır, docker-compose'a dahil değil)
- **Versiyonlu API**: `POST/GET/PATCH/DELETE /api/v1/...`
- **Versiyonsuz**: `GET /health`
- **Auth header**: `Authorization: Bearer <accessToken>` (REST). Cookie **kullanılmıyor**.
- **Content-Type**: `application/json`, dosya yükleme hariç (`multipart/form-data`).

### Standart REST response zarfı

Başarılı:
```json
{ "success": true, "data": { /* ... */ }, "meta": { /* opsiyonel, pagination */ } }
```

Hatalı:
```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [] } }
```

`error.details` her zaman olmayabilir. `error.code` sabit bir string enum'dur (aşağıya bakın), programatik olarak dallanmak için kullanılmalı — `message` insan-okunur, sürüm arası değişebilir.

### Hata kodları → HTTP status

| code | status | Ne zaman |
|---|---|---|
| `VALIDATION_ERROR` | 422 | express-validator kural ihlali |
| `BAD_REQUEST` | 400 | Geçersiz iş kuralı girdisi (örn. olmayan departmentId) |
| `UNAUTHORIZED` | 401 | Token yok/geçersiz/süresi dolmuş, yanlış şifre |
| `FORBIDDEN` | 403 | RBAC/kaynak-seviyeli yetki reddi |
| `NOT_FOUND` | 404 | Kaynak yok |
| `CONFLICT` | 409 | Unique ihlali (örn. email zaten kayıtlı) |
| `TOO_MANY_REQUESTS` | 429 | Rate limit aşıldı |
| `UPLOAD_LIMIT_FILE_SIZE` | 413 | Multer boyut limiti aşıldı |
| `UPLOAD_*` | 400 | Diğer multer hataları |
| `INTERNAL_ERROR` | 500 | Beklenmeyen hata |
| `AI_UNAVAILABLE` | 503 | AI asistanı için hiçbir generation provider kullanılamıyor (bkz §3.12) |
| `AI_NOT_INDEXED` | 409 | Aktif bir AI index run yok — retrieval/generation çalıştırılamaz |
| `AI_UPSTREAM_ERROR` | 502 | Sağlayıcı (Claude/Gemini) çağrısı hata döndü |

---

## 1. Kimlik doğrulama

### Akış

1. `POST /api/v1/auth/register` — self-servis kayıt. Rol her zaman `employee` olarak atanır (client `role` gönderemez), `status: active`. Yükseltilmiş roller sadece admin/HR tarafından `PATCH /users/:id` ile verilir.
2. `POST /api/v1/auth/login` → `{ user, accessToken, refreshToken, accessTokenExpiresIn }`
3. `POST /api/v1/auth/refresh` → aynı zarf (rotation — bkz. §1.3)
4. `POST /api/v1/auth/logout`
5. `GET /api/v1/auth/me` (auth gerekli)

### 1.1 Token ömürleri

| Token | Ömür | Secret env | Payload |
|---|---|---|---|
| Access | **15 dakika** | `JWT_ACCESS_SECRET` | `{ sub: userId, role, orgId, iat, exp }` |
| Refresh | **7 gün** | `JWT_REFRESH_SECRET` | `{ sub: userId, familyId, jti, iat, exp }` |

`jti` = DB'deki `RefreshToken.id`. Access token payload'ındaki `orgId`, tek seed
edilmiş `Organization` satırının id'sidir (multi-org yok).

### 1.2 Saklama yeri

Access + refresh token'lar **response body'de JSON** olarak dönülür — httpOnly
cookie **kullanılmıyor**. Sebep: web/Electron/mobil aynı sözleşmeyi paylaşsın
diye (mimari belgesi §1.3). Client'lar token'ları kendi güvenli storage'ında
tutmaktan sorumlu (web: memory/localStorage, Electron: keytar/electron-store,
mobil: SecureStore).

### 1.3 Refresh rotation + reuse detection

Her `POST /auth/refresh` çağrısı **tek kullanımlıktır**:

- Başarılı bir refresh, eski kaydı `revoked_at` ile işaretler, aynı `family_id`
  ile **yeni** bir `RefreshToken` satırı + yeni access/refresh çifti üretir.
- Zaten kullanılmış (yani `replaced_by_token_id` set edilmiş) bir refresh
  token tekrar sunulursa: **reuse detected** → o `family_id`'ye ait TÜM
  token'lar iptal edilir → `401 UNAUTHORIZED` ("Refresh token has been
  revoked, please log in again") → kullanıcı yeniden login olmalı.
- `POST /auth/logout` çağrısı sadece ilgili tek token'ı revoke eder (family
  geneli değil) — bilinçli bir tasarım: logout kötüye kullanım sinyali
  değildir, tek oturumu kapatır.

**Eşzamanlılık garantisi**: `refresh()` DB transaction'ı içinde
`SELECT ... FOR UPDATE` row lock kullanıyor, bu yüzden aynı refresh token ile
**eşzamanlı** (paralel) birden fazla `POST /auth/refresh` çağrısı da güvenli —
sadece biri kazanır, kaybedenler reuse-detected'a düşer. **Ama dikkat**:
kaybedenler "reuse" olarak yorumlandığı için **kazananın yeni token'ı da
dahil tüm family iptal edilir**. Bu kasıtlı ve güvenli bir davranış (şüpheli durumda
oturumu kapat), ama şu sonucu doğuruyor: **client'lar aynı anda birden fazla
refresh çağrısı başlatmamalı** — tek bir "in-flight refresh" promise/mutex
paylaşılmalı (örn. zaten bir refresh sürüyorsa yeni çağrılar onun sonucunu
beklesin, yeni bir istek atmasın). Bu, tüm istemcilerin auth katmanının
uyması gereken bir kural; özellikle §4.1'deki "socket kopunca reconnect+
refresh" akışında birden fazla bileşen aynı anda refresh tetiklemesin diye.

### 1.4 RBAC rolleri

`employee | developer | sales | hr | admin` — düz liste, hiyerarşi yok
(`admin` her şeye erişebilir ama "developer > employee" gibi bir sıralama
kodda **yok**).

Örnek kaynak-seviyeli kurallar (uygulanmış, `services/authz.service.ts`):

| Aksiyon | Kural |
|---|---|
| Kanal yönetimi (üye ekle/çıkar/arşivle) | `ChannelMember.channelRole=admin` OYA global `admin` |
| Mesaj düzenle | Sadece gönderen (`admin` dahil kimse başkasının sözünü değiştiremez) |
| Mesaj sil | Gönderen VEYA global `admin` |
| Leave request review, her aşama | Kimse **kendi** talebini onaylayamaz/reddedemez (`hr`/`admin` dahil) |
| Leave request review, `pending` aşaması | Departmanın `managerId`'si OYA `hr`/`admin` |
| Leave request review, `manager_approved` aşaması | Sadece `hr`/`admin` |
| Leave request iptal | Sahibi (sadece `pending`/`manager_approved`) VEYA `hr`/`admin` (`approved` dahil her terminal-olmayan durumda) |
| Leave balance görüntüleme | Kendisi, `hr`/`admin`, veya hedef kullanıcının departman manager'ı |
| Ticket kapatma (`status:closed`) | Sadece `assignedToId` VEYA global `admin` |
| Ticket düzenleme (başlık, açıklama, öncelik, departman) | Oluşturan, `assignedToId` VEYA global `admin` |
| Ticket silme | Oluşturan VEYA global `admin` |
| Ticket comment düzenle/sil | Sadece yazan VEYA global `admin` |
| Ticket görünürlüğü | **Kısıtlama yok** — herhangi bir authenticated kullanıcı tüm ticket'ları görebilir, panoda taşıyabilir ve atayabilir |
| Toplantı görüntüleme | Davetliler VEYA global `admin` |
| Departman/kullanıcı yönetimi (create/update) | `admin` veya `hr` |
| Kullanıcı silme (soft-delete) | Sadece `admin` |

### 1.5 Şifre kuralları

bcrypt, `BCRYPT_ROUNDS` env (varsayılan 12). Uzunluk: en az 8 karakter,
en fazla 72 bayt (bcrypt gerisini okumaz; `utils/password.ts`). Login hatası "Invalid email or
password" olarak döner — kullanıcı var mı yok mu ayrımı yapılmaz.

---

## 2. Pagination — iki farklı standart (kasıtlı)

### 2.1 Offset (kullanıcı/departman/kanal/ticket/leave-request/meeting/notification listeleri)

Query: `?page=1&pageSize=20&sort=<field>&order=ASC|DESC&q=<arama>`
(`pageSize` max 100, default 20).

Response `meta`:
```json
{ "page": 1, "pageSize": 20, "total": 42, "totalPages": 3 }
```

### 2.2 Cursor/keyset (mesaj geçmişi + thread yanıtları)

`GET /channels/:channelId/messages?before=<messageId>&limit=<n>` ve
`GET /messages/:id/replies?before=<messageId>&limit=<n>` (limit max 100,
default 30) — **aynı** cursor parametre adları/response şekli, ikincisi
sadece `replyToMessageId = :id` ile scope'lanmış (bkz §3.6). Sıralama
`createdAt DESC, id DESC` (tiebreaker). Response `meta`: `{ "hasMore": boolean }`.
İlk sayfa için `before` parametresini atlayın.

`GET /messages/search` bu kategoriye **girmiyor** — offset pagination
kullanıyor, bkz §2.1 ve §3.6.

---

## 3. REST Endpoint'leri

Aksi belirtilmedikçe hepsi `Authorization: Bearer <accessToken>` gerektirir ve
`/api/v1` altındadır.

### 3.1 Health (versiyonsuz, auth gerekmez, rate-limit yok)

| Method | Path | Response |
|---|---|---|
| GET | `/health` | `{status, db, uptimeSeconds, timestamp}` |

### 3.2 Auth (`/auth`) — sıkı rate limit: 10 istek/dk/IP+email (register/login/refresh)

| Method | Path | Auth | Body | Not |
|---|---|---|---|---|
| POST | `/auth/register` | - | `{email, password, firstName, lastName, departmentId?}` | 201, role her zaman `employee` |
| POST | `/auth/login` | - | `{email, password}` | 200 → `{user, accessToken, refreshToken, accessTokenExpiresIn}` |
| POST | `/auth/refresh` | - | `{refreshToken}` | 200 → yeni çift. Bkz §1.3 |
| POST | `/auth/logout` | - | `{refreshToken}` | 200, idempotent (geçersiz token da "başarılı" sayılır) |
| GET | `/auth/me` | ✓ | - | Kendi profilini döner |

### 3.3 Users (`/users`)

| Method | Path | Auth/Rol | Body / Query |
|---|---|---|---|
| GET | `/users` | herkes | `?role=&status=&departmentId=&q=` + offset pagination |
| GET | `/users/:id` | herkes | - |
| PATCH | `/users/me` | herkes (kendi) | `{firstName?, lastName?, avatarFileId?}` |
| POST | `/users/me/change-password` | herkes (kendi) | `{currentPassword, newPassword}` → `{changed, accessToken, refreshToken, accessTokenExpiresIn}` |
| POST | `/users` | `admin`,`hr` | `{email, password, firstName, lastName, role?, departmentId?}` |
| PATCH | `/users/:id` | `admin`,`hr` (admin hesaplarını yalnızca `admin`) | `{role?, status?, departmentId?}` |
| DELETE | `/users/:id` | `admin` | Soft delete (`paranoid`) |

Şifre değişince kullanıcının **tüm** refresh token'ları iptal edilir ve soketleri
kapatılır. İsteği yapan client yanıttaki yeni token'larla devam eder ve soketini
bunlarla yeniden açar. Diğer cihazlardaki access token'lar en fazla kendi ömürleri
(15 dakika) kadar daha geçerli kalır.

Kullanıcı DTO'sunda `passwordHash` **hiçbir zaman** dönmez (model `defaultScope`
ile hariç tutuluyor).

**`managedDepartmentIds: string[]`** — `user.id`'nin `Department.managerId`
olduğu departmanların id listesi. Sadece `POST /auth/register`, `POST /auth/login`
ve `GET /auth/me` yanıtlarındaki `user` nesnesinde doldurulur
(`user.service.ts::toUserDTOWithManagement()`); `GET /users`, `GET /users/:id`
gibi diğer user-DTO döndüren endpoint'lerde her zaman `[]` döner (liste
başına ekstra sorgu maliyetinden kaçınmak için) — client "manager" olup
olmadığını (bir rol değil, bir ilişki olduğu için) buradan anlar, onaylar
görünümünü gösterip göstermeyeceğine karar verir.

### 3.4 Departments (`/departments`)

| Method | Path | Auth/Rol |
|---|---|---|
| GET | `/departments` | herkes, offset pagination |
| GET | `/departments/:id` | herkes |
| POST | `/departments` | `admin`,`hr` — body `{name, managerId?}` |
| PATCH | `/departments/:id` | `admin`,`hr` — body `{name?, managerId?}` |
| DELETE | `/departments/:id` | `admin` |

**`managerId`** (nullable, FK → `users.id`): departman yöneticisi bir
**ilişki**dir, bir rol değil — `USER_ROLES`'a `manager` diye bir değer
eklenmedi, roller düz kalmaya devam ediyor (§1.4). `managerId` şu an sadece
leave-request onay zincirinin 1. aşamasını çözmek için kullanılıyor (bkz
§3.8). `managerId` verilirse var olan bir kullanıcıya işaret etmeli, yoksa
`400 BAD_REQUEST`.

### 3.5 Channels (`/channels`) — düz departman modeli, DM = `type:'dm'` (2+ üye)

| Method | Path | Auth/Rol | Not |
|---|---|---|---|
| GET | `/channels` | herkes | Sadece **kendi üye olduğu** kanallar; `?type=public\|private\|dm`. DTO'da her kanala `unreadCount`, `lastReadMessageId`, `lastMessage` bulunur — bkz aşağı |
| POST | `/channels` | herkes | `{type, name?, departmentId?, memberIds?}`. `type≠dm` ise `name` zorunlu. Oluşturan otomatik `channelRole:admin` üye olur. Grup DM: `type:'dm'` + 2'den fazla `memberIds` |
| POST | `/channels/dm` | herkes | `{userIds: [...]}` — **get-or-create**. Çağıran + `userIds` tam olarak aynı üye setine sahip bir DM kanalı zaten varsa onu döner (`200`), yoksa oluşturur (`201`). Bkz aşağı |
| GET | `/channels/:channelId` | üye | 403 üye değilse |
| GET | `/channels/:channelId/members` | üye | |
| POST | `/channels/:channelId/join` | herkes | Sadece `type:'public'` kanallar için — private/dm'e sadece admin ekleyebilir |
| POST | `/channels/:channelId/leave` | üye | |
| POST | `/channels/:channelId/members` | kanal-admin veya global-admin | body `{userId}`. `type:'dm'` kanala kimse eklenemez (`400`): geçmiş mesajlar o kişiler için yazıldı |
| DELETE | `/channels/:channelId/members/:userId` | kanal-admin veya global-admin | |
| GET | `/channels/:channelId/attachments` | üye | `?type=image\|file` (zorunlu) + offset pagination (§2.1). Kanaldaki mesajlara `FileAttachment` ile eklenmiş dosyaları döner, `File.mimeType`'a göre filtrelenir (`image/*` vs geri kalanı), en yeni önce. Channel-info panelinin Media/Files sekmeleri için — bkz `message.service.ts::listChannelAttachments` |
| POST | `/channels/:channelId/archive` | kanal-admin veya global-admin | Arşivlenen kanala yeni mesaj yazılamaz (`403`) |

**`GET /channels` DTO ek alanları** (sadece liste endpoint'inde, `GET /channels/:channelId`'de yok):
- `unreadCount`: o kanalda, çağıranın `lastReadMessageId`'sinden sonra
  gelen, çağırana ait olmayan, üst-seviye (thread yanıtı olmayan) mesaj
  sayısı.
- `lastReadMessageId`: çağıranın o kanaldaki `ChannelMember.lastReadMessageId`'si (`null` olabilir).
- `lastMessage`: `{id, body, senderId, createdAt}` — kanaldaki en son
  üst-seviye mesajın önizlemesi, hiç mesaj yoksa `null`.

Bu üç alan, sayfadaki **tüm kanallar için tek bir ek sorgu** ile hesaplanıyor
(kanal başına değil) — `channel.service.ts::attachChannelListMeta()`, ham SQL
(`DISTINCT ON` + `channel_members`/`messages` join) kullanıyor çünkü her
kanalın "okunmamış" eşiği farklı bir `lastReadMessageId`'ye bağlı ve
`pagination.service.ts::paginate()` bunu ifade edemiyor.

**Not**: DM kanal de-duplication `POST /channels/dm` üzerinden
routed — `channel.service.ts::findExistingDmChannel()` bu endpoint'in
içinde çağrılıyor. Yine de **race condition riski tam çözülmedi**: eşzamanlı iki `POST /channels/dm` çağrısı
teorik olarak iki ayrı DM kanalı oluşturabilir (unique constraint yok);
pratikte düşük olasılıklı.

### 3.6 Messages (kanal alt-kaynağı + doğrudan `/messages/:id`)

| Method | Path | Auth | Not |
|---|---|---|---|
| GET | `/channels/:channelId/messages` | üye | Cursor pagination, bkz §2.2. **Sadece üst-seviye mesajlar** — `replyToMessageId IS NOT NULL` olan thread yanıtları bu listede yok, bkz "Threads" altında |
| POST | `/channels/:channelId/messages` | üye | `{body?, replyToMessageId?, fileIds?, tempId?}`. `body` boşsa `fileIds` zorunlu, en fazla 20.000 karakter (`MAX_MESSAGE_LENGTH`). **Socket'e de broadcast eder** (`message:new`, `tempId` verildiyse broadcast payload'ına da eklenir — `message:send` socket yolundaki `tempId` ile aynı amaç: gönderenin kendi optimistic satırını `tempId` ile eşleştirebilmesi, iki istemcinin aynı kanalda eşzamanlı dosya ekli mesaj göndermesi durumunda bile belirsizlik olmadan) |
| GET | `/messages/search` | herkes | `?q=<terim>&channelId=<opsiyonel>` + offset pagination (§2.1). Bkz "Search" altında |
| GET | `/messages/:messageId/replies` | üye | Cursor pagination, bkz §2.2. `replyToMessageId = :messageId` olan mesajlar |
| PUT | `/messages/:messageId/reactions` | üye | `{emoji}` — bkz "Reactions" altında |
| DELETE | `/messages/:messageId/reactions` | üye | `{emoji}` (body veya query) — bkz "Reactions" altında |
| PATCH | `/messages/:messageId` | gönderen | `{body}` |
| DELETE | `/messages/:messageId` | gönderen veya admin | Soft delete |

`createMessage()` REST ve `message:send` socket event'i tarafından **aynı**
`services/message.service.ts` fonksiyonu üzerinden çağrılır.

**Mesaj DTO'sundaki hesaplanan alanlar** (`toMessageDTO()`, tüm mesaj listeleme/get
endpoint'lerinde):
- `reactions`: `[{emoji, count, userIds: [...], reactedByMe: boolean}]` —
  emoji'ye göre gruplanmış. `reactedByMe`, çağıranın kendi user id'sinin
  `userIds` içinde olup olmadığına bakar. **Önemli**: bu alan sadece REST
  list/get çağrılarında (çağıranın kimliği bilindiğinde) doğru hesaplanır.
  Socket broadcast'leri (`message:new`/`message:updated`) aynı DTO'yu
  **tüm** `channel:{id}` odasına tek bir payload olarak yayınladığı için
  (viewer-özel hesaplama yok — bu, gönderen bilgisi gibi diğer DTO
  alanlarının da zaten viewer-agnostik olduğu bu kod tabanındaki mevcut
  yayın modeliyle tutarlı), broadcast edilen kopyalarda `reactedByMe` her
  zaman `false` döner. Client'lar kendi kullanıcı id'lerini `userIds`'e
  karşı kontrol ederek daha güvenilir sonuç alabilir.
- `replyCount` / `lastReplyAt`: bu mesaja `replyToMessageId` ile işaret eden
  mesaj sayısı ve en son yanıtın `createdAt`'i (`null` olabilir).

**Reactions**: `PUT /messages/:messageId/reactions` idempotent — aynı emoji
zaten varsa no-op (yine `200` + güncel mesaj DTO'su döner). Caller,
mesajın kanalının üyesi olmalı (aynı `assertChannelMember` kontrolü,
`createMessage()` ile aynı yetkilendirme). `(messageId, userId, emoji)`
üzerinde unique constraint var — bir kullanıcı aynı mesaja aynı emoji ile
sadece bir kez reaksiyon verebilir, farklı emoji'lerle birden fazla
reaksiyon verebilir. Socket'e `reaction:added`/`reaction:removed` broadcast
edilir (sadece gerçekten bir satır eklendiğinde/silindiğinde — idempotent
no-op'ta broadcast yok), bkz §4.3.

**Threads**: `GET /messages/:messageId/replies`, ana kanal timeline'ıyla
**aynı** cursor pagination mantığını kullanır (`before`/`limit` parametre
adları, `{hasMore}` response şekli), sadece `channelId` yerine
`replyToMessageId = :messageId` ile filtrelenmiş. Ana timeline
(`GET /channels/:channelId/messages`) thread yanıtlarını
**içermiyor** — `replyToMessageId IS NOT NULL` olan mesajlar sadece bu
endpoint üzerinden erişilebilir. Bu filtre cursor karşılaştırmasının
çalıştığı WHERE clause'un **parçası** (post-filter değil), yani sayfalama
matematiği bozulmuyor.

**Search**: `GET /messages/search?q=&channelId=` — Postgres
`ILIKE '%terim%'` (`tsvector` kolonu yok). `channelId`
verilirse sadece o kanalda (üyelik kontrol edilir), verilmezse çağıranın
üye olduğu **tüm** kanallarda arar. Offset pagination kullanır
(`pagination.service.ts::paginate()` — bu, mesajın kendi attribute'ları
üzerinde filtrelenmiş sıradan bir sorgu olduğu için doğrudan uyuyor, cross-table
agregasyon gerektiren §3.5'teki `unreadCount` hesaplamasının aksine).
Thread yanıtları da arama sonuçlarına dahil (ana timeline'dan hariç
tutulmasıyla karıştırılmamalı — arama farklı bir kullanım senaryosu).

### 3.7 Files (`/files`) — bkz. §5 için tam akış

| Method | Path | Auth | Not |
|---|---|---|---|
| POST | `/files` | herkes | `multipart/form-data`, alan adı **`file`**. Opsiyonel `attachableType`+`attachableId` body alanları ile tek istekte attach de yapılabilir. Çalıştırılabilir dosyalar (`.exe`, `.bat`, `.ps1` vb.) ve kullanıcı kotasını (`USER_STORAGE_QUOTA_MB`) aşan yüklemeler `400` alır; kullanıcı başına `UPLOAD_RATE_LIMIT_MAX`/dk |
| GET | `/files/:id` | yetkiliyse | `{url, expiresInSeconds, file}` — presigned GET URL. `?variant=thumbnail` verilirse (sadece resim dosyaları, 256×256 webp) orijinal yerine thumbnail nesnesine işaret eden presigned URL döner — thumbnail'i olmayan bir dosya için `variant=thumbnail` `400 BAD_REQUEST` döner |
| POST | `/files/:id/attach` | yetkiliyse | `{attachableType, attachableId}` |
| DELETE | `/files/:id` | uploader veya admin | MinIO + DB'den siler |

### 3.8 Leave Requests (`/leave-requests`) — iki aşamalı onay zinciri

**Durum makinesi** (`LEAVE_REQUEST_STATUSES`: `pending | manager_approved |
approved | rejected | cancelled`):

```
pending          -> manager_approved | rejected   (departmanın manager'ı, VEYA hr/admin — bu aşamayı atlayabilir)
manager_approved -> approved | rejected            (sadece hr/admin)
```

- **Oluşturmada otomatik atlama**: talep sahibinin departmanı yoksa, VEYA
  departmanın `managerId`'si yoksa, VEYA talep sahibi departmanın manager'ının
  ta kendisiyse → talep doğrudan `manager_approved` olarak oluşturulur
  (aksi halde geçerli bir 1. aşama onaylayıcısı olmayan bir talep sonsuza
  kadar `pending` kalırdı). Aksi halde `pending` olarak başlar.
- Kim onaylayabilir, hangi aşamada: `pending` iken departmanın manager'ı OYA
  `hr`/`admin`; `manager_approved` iken **sadece** `hr`/`admin`. Sonuçtaki
  durum `(mevcut durum, reviewer'ın talebe ilişkisi)` çiftinden sunucu
  tarafında türetilir — client sadece `decision` gönderir.
- **`overlap` doğrulaması** (oluşturmada): aynı kullanıcının
  `pending`/`manager_approved`/`approved` durumundaki başka bir talebiyle
  tarih aralığı çakışan yeni bir talep `400 BAD_REQUEST` döner (var olan
  `endDate >= startDate` kontrolüne ek).

| Method | Path | Auth/Rol |
|---|---|---|
| GET | `/leave-requests` | herkes → kendisininkiler + (varsa) yönettiği departman(lar)daki kullanıcıların talepleri; `hr`/`admin` → hepsi, `?status=&userId=` |
| GET | `/leave-requests/balance` | herkes (kendisi) veya `hr`/`admin`/talep sahibinin departman manager'ı — `?userId=&year=`. `userId` verilmezse kendisi, `year` verilmezse içinde bulunulan yıl |
| POST | `/leave-requests` | herkes — `{type, startDate, endDate, reason?}` (ISO 8601 tarih) |
| GET | `/leave-requests/:id` | sahibi, talep sahibinin departman manager'ı veya `hr`/`admin` |
| POST | `/leave-requests/:id/review` | departmanın manager'ı (sadece `pending` iken) veya `hr`/`admin` (her iki aşamada) — **body şekli değişti**: `{decision:'approve'|'reject', reviewNote?}` (eskiden `{status:'approved'|'rejected'}` idi — **breaking change**, repo içinde başka çağıran yoktu) |
| POST | `/leave-requests/:id/cancel` | sahibi (sadece `pending`/`manager_approved` iken) veya `hr`/`admin` (`approved` dahil, terminal-olmayan her durumda — HR onay-sonrası plan değişikliklerini yönetebilsin diye) |

Review sonrası talep sahibine `leave_request_reviewed` notification'ı +
socket `notification:new` gönderilir.
**Yeni**: `POST /leave-requests` sonrasında, çözümlenen 1. aşama
onaylayıcısına (departman manager'ı, ya da oluşturmada otomatik atlandıysa
tüm `hr`/`admin` kullanıcılarına) `leave_request_submitted` notification'ı
gönderilir — `ticket.service.ts`'in `POST /:id/assign` bildirim deseniyle
aynı (`createNotification` + `notification:new`).

**Audit trail** — `leave_request_reviews` (`id, leave_request_id, reviewer_id,
stage:'manager'|'hr', decision:'approve'|'reject', note, created_at`): her
aşama kararının tam geçmişi, client-side onay stepper'ı bunun üzerinden
render edilir. `LeaveRequest.reviewedById`/`reviewedAt`/`reviewNote`
kolonları **sadece son kararın** denormalize bir işaretçisi olarak
korunmaya devam ediyor (geriye dönük uyumluluk için) — asıl doğruluk kaynağı
review tablosu.

**Balance** (`leave_balances`: `id, user_id, year, type, entitled_days,
carried_over_days`) — `GET /leave-requests/balance` yanıtı, `LEAVE_REQUEST_TYPES`
her biri için bir giriş döner:
```json
[{ "type": "annual", "entitledDays": 20, "carriedOverDays": 0, "usedDays": 3, "pendingDays": 2, "remainingDays": 15 }, ...]
```
`usedDays`/`pendingDays` **her zaman türetilir**, hiç saklanmaz:
`usedDays` = o kullanıcının o yıl+tip için `approved` taleplerinin iş günü
toplamı; `pendingDays` = aynısı `pending`+`manager_approved` için.
`remainingDays = entitled + carriedOver - used - pending` — **sadece**
`annual` tipi entitlement'tan düşer (`LEAVE_TYPE_DEDUCTS_ENTITLEMENT`);
diğer tipler (`sick`/`unpaid`/`other`) izlenir/gösterilir ama entitlement'a
karşı düşülmez, bu yüzden onlarda `remainingDays: null` döner. İş günü sayımı
Pzt-Cum (tatil takvimi yok, kapsam dışı); yıl sınırını aşan talepler
(`utils/dates.ts::splitBusinessDaysByYear`) gün sayısını dokunduğu her yıla
böler. O yıl için `leave_balances` satırı varsa kalan günü aşan `annual`
talep hem oluşturulurken hem son onayda `400` alır. Satır yoksa hak bilinmiyor
demektir, kontrol yapılmaz ve karar HR'a kalır.

**Takım takvimi** — `GET /leave-calendar?from=&to=&departmentId=` (`/leave-requests` altında değil, **ayrı, üst-seviye bir endpoint** —
`services/leaveRequest.service.ts::getLeaveCalendar()`, tam DTO'nun
filtrelenmiş hali değil, **yapısal olarak ayrı** bir redakte projeksiyon):
```json
[{ "id": "...", "userId": "...", "user": {"id":"...","firstName":"...","lastName":"...","avatarFileId":null,"departmentId":"..."}, "type": "annual", "status": "approved", "startDate": "2027-04-01", "endDate": "2027-04-02" }]
```
`reason` ve `reviewNote` **hiçbir zaman** dönmez. `type` yalnızca kişinin
kendisine, departman yöneticisine ve `hr`/`admin`'e döner; diğerleri `null`
alır (hastalık izni sağlık verisidir) ve kişinin sadece yok olduğunu görür. Sadece `pending`/
`manager_approved`/`approved` durumları dahil. Aralık en fazla ~92 gün,
aşarsa `400 BAD_REQUEST`. `departmentId` verilmezse çağıranın kendi
departmanı; `hr`/`admin` herhangi bir `departmentId` geçebilir, diğerleri
sadece kendi departmanlarını.

### 3.9 Tickets (`/tickets`)

| Method | Path | Auth/Rol |
|---|---|---|
| GET | `/tickets` | herkes — **görünürlük kısıtlaması yok**, `?status=&priority=&assignedToId=&departmentId=&q=` |
| POST | `/tickets` | herkes — `{title, description?, priority?, departmentId?}`. Socket'e `ticket:created` broadcast eder |
| GET | `/tickets/:id` | herkes |
| PATCH | `/tickets/:id` | oluşturan, atanan veya global `admin`. Socket'e `ticket:updated` broadcast eder |
| DELETE | `/tickets/:id` | oluşturan veya global `admin` (soft-delete). Socket'e `ticket:deleted` broadcast eder |
| POST | `/tickets/:id/assign` | herkes — `{assignedToId}`. Atanan kişiye `ticket_assigned` notification gider. Socket'e `ticket:updated` broadcast eder |
| POST | `/tickets/:id/status` | herkes, ama `status:'closed'` sadece assignee/admin. Socket'e `ticket:updated` broadcast eder |
| GET | `/tickets/:id/comments` | herkes, offset pagination |
| POST | `/tickets/:id/comments` | herkes — `{body}`. Ticket'ın oluşturanına ve mevcut assignee'sine `ticket_comment_added` notification gider (yorumu yazan hariç) |
| PATCH | `/tickets/:id/comments/:commentId` | yazan veya global `admin` — `{body}` |
| DELETE | `/tickets/:id/comments/:commentId` | yazan veya global `admin` |

**`q` parametresi**:
`title`/`description` üzerinde Postgres `ILIKE '%terim%'`, `message.service.ts::searchMessages`'ın
deseniyle aynı.

**`assignedToId=none`**: "atanmamış" anlamına gelen özel bir değer
(`WHERE assigned_to_id IS NULL`) — UUID validasyonundan önce özel olarak
ele alınır, `none` da UUID de değilse `422 VALIDATION_ERROR`.

**Ticket comments** (`ticket_comments`: `id, ticket_id, author_id, body,
created_at, updated_at`) — düzenleme/silme yetkisi `authz.service.ts::assertCanEditTicketComment`
ile `assertMessageEditable`'ın aynısı şekilde uygulanıyor (yazan veya admin).

### 3.10 Meetings (`/meetings`)

| Method | Path | Auth/Rol |
|---|---|---|
| GET | `/meetings` | herkes → sadece davetli olduğu toplantılar; `?from=&to=` (ISO 8601) |
| POST | `/meetings` | herkes — `{title, description?, startTime, endTime, location?, channelId?, participantIds?}`. Organizatör otomatik `accepted` katılımcı |
| GET | `/meetings/:id` | davetli veya global `admin` |
| POST | `/meetings/:id/respond` | davetli — `{rsvpStatus: invited\|accepted\|declined\|tentative}` |

Davet edilenlere `meeting_invite` notification + socket `notification:new`.

### 3.11 Notifications (`/notifications`)

| Method | Path | Auth |
|---|---|---|
| GET | `/notifications` | herkes — sadece kendisininkiler, `?isRead=true\|false` |
| POST | `/notifications/read-all` | herkes |
| POST | `/notifications/:id/read` | sahibi |

---

### 3.12 AI Assistant

Repo kodu üzerinde RAG (retrieval-augmented generation) tabanlı bir kod
asistanı — Postgres + pgvector ile lokal semantic + lexical hibrit arama,
ardından bir generation provider (gerçek Claude API ya da anahtar yokken
offline bir stub) ile yanıt üretimi. Erişim `AI_ALLOWED_ROLES` env'i ile
kontrol edilir (varsayılan `developer,sales,admin`) — izin verilmeyen bir
rol her AI endpoint'inde `403 FORBIDDEN` alır (`services/ai/aiQuery.service.ts::assertCanUseAi`).

| Method | Path | Auth/Rol | Not |
|---|---|---|---|
| GET | `/ai/status` | izinli rol | `{enabled, provider, hasApiKey, model, embeddingsEnabled, activeRun}` — `hasApiKey` sadece bir anahtarın **tanımlı olup olmadığını** söyler, anahtarın kendisi asla dönmez |
| POST | `/ai/query` | izinli rol, rate-limitli (`AI_RATE_LIMIT_MAX`/`AI_RATE_LIMIT_WINDOW_MS`, varsayılan 10/60000ms, `req.user.id` bazlı) | `{question, channelId?, parentQueryId?, stream?}` (`stream` varsayılan `true`). Streaming modda `201 {queryId, status:'streaming', citations}` döner — yanıtın kendisi `ai:answer:*` socket event'leriyle gelir (bkz §4.3). `stream:false` ile tüm üretim tamamlanana kadar bekler, `201 {queryId, answer, citations}` döner |
| GET | `/ai/queries` | herkes → sadece kendi sorguları, offset pagination (§2.1); `admin` `?userId=` ile başka bir kullanıcının sorgularını görebilir |
| GET | `/ai/queries/:id` | sahibi veya `admin` |
| POST | `/ai/search` | izinli rol | `{q, limit?}` → **sadece retrieval**, Claude/stub hiç çağrılmaz → `[{path, startLine, endLine, heading, content, score}]`. Anahtar olmadan da tam çalışır — retrieval'ı izole test etmek için |
| POST | `/ai/index` | `admin` | `201`, ağır işi (walk/chunk/embed) **awaitlemeden** başlatır (oluşturulan run, `status:'running'` ile hemen döner), arka planda tamamlanır. Zaten bir run çalışıyorsa `409 CONFLICT` |
| GET | `/ai/index/status` | izinli rol | `{latest, active}` — en son (herhangi bir durumdaki) run ve o an aktif olan run |
| GET | `/ai/index/runs` | `admin` | offset pagination (§2.1) |
| GET | `/ai/documents` | `admin` | `?q=` (path üzerinde ILIKE) + offset pagination — **sadece aktif run'ın** dosyalarını listeler |

**Indexing pipeline** (`services/ai/indexing.service.ts`, `npm run ai:index`
ile veya `POST /ai/index` ile tetiklenir): repo kökünden (`AI_INDEX_ROOT`,
varsayılan repo kökü) dosyaları tarar (`fileWalker.ts` — uzantı allow-list +
dizin/dosya deny-list + **sabit kodlanmış, env ile kapatılamayan** bir
güvenlik kuralı: `.env`/`.env.*` (`.env.example` hariç), `*.pem`, `*.key`,
`*.p12`, `id_rsa*` **asla** indekslenmez), her dosyayı satır bazlı,
fonksiyon/class/heading sınırlarını tercih eden pencerelerle parçalara
böler (`chunker.ts`), yerel bir embedding modeliyle (`@huggingface/transformers`,
`Xenova/all-MiniLM-L6-v2`, 384 boyut) vektörler üretir. **Model yüklenemezse**
(örn. ağdan model ağırlıkları indirilemezse) çalışma **başarısız
olmaz**, sadece o run'da embedding'ler `NULL` kalır ve retrieval salt lexical
(Postgres full-text) moda düşer. Aynı `path` + aynı
`content_hash`'e sahip dosyalar için önceki aktif run'ın embedding'leri
kopyalanır (ucuz re-index). Yeni run başarıyla bitince eskisiyle atomik yer
değiştirir (`is_active`), sadece son 2 run saklanır (eskiler cascade silinir).

**Retrieval** (`services/ai/retrieval.service.ts`): pgvector kosinüs mesafesi
(`<=>`) ile vektör arama + Postgres `tsvector`/`websearch_to_tsquery` ile
lexical arama, **paralel** çalıştırılır, Reciprocal Rank Fusion ile
birleştirilir, komşu/örtüşen chunk'lar tek blokta birleştirilir, toplam
içerik `AI_CONTEXT_MAX_CHARS` (varsayılan 24000) karaktere göre bütçelenir
(en düşük skorlu bloklar önce düşer).

**Generation provider seçimi** (`services/ai/index.ts::getGenerationProvider`):
`AI_ENABLED` açık VE `ANTHROPIC_API_KEY` doluysa (VE `AI_GENERATION_PROVIDER` `'auto'`
ya da `'claude'`) → gerçek Claude (`@anthropic-ai/sdk`, streaming). Aksi halde,
`GEMINI_API_KEY` doluysa (VE `AI_GENERATION_PROVIDER` `'auto'` ya da `'gemini'`)
→ gerçek Gemini (`@google/genai`, streaming) — Claude'un alternatifi, aynı
`GenerationProvider` arayüzü üzerinden, hangi anahtar mevcutsa o kullanılır
(Claude her ikisi de doluysa öncelikli). Aksi halde, `AI_GENERATION_PROVIDER`
`'stub'` ise ya da (`'auto'` VE `NODE_ENV≠production`) ise → stub provider
(alınan context bloklarından deterministik, kelime kelime "streamlenen" bir
yanıt üretir — gerçek bir model çağrısı yok, ama socket streaming/DB
persistence/citation-eşleme akışının **tamamı** gerçek koddan geçer). Hiçbiri
uygun değilse `503 AI_UNAVAILABLE`.

**`@ai` chat mention** (`services/ai/aiMention.service.ts`): bir mesaj
`<@00000000-0000-4000-8000-00000000a1a1>` içeriyorsa ya da `/^@ai\b/i` ile
eşleşiyorsa (hem REST `POST /channels/:id/messages` hem `message:send` socket
event'i tetikler, **fire-and-forget** — mesaj gönderme isteğinin yanıtını
bloklamaz), bot kullanıcı önce bir "Düşünüyorum..." placeholder mesajı
yazar (tetikleyici mesaj bir thread yanıtıysa aynı thread'e, değilse
kanalın kök seviyesine), ardından `answerQuestion()` tamamlanınca placeholder
**tek bir güncelleme** ile nihai cevaba değiştirilir (token-by-token DB yazımı
yok — o akış sadece socket event'leri üzerinden). Bot'un kendi mesajları asla
kendini tetiklemez (loop koruması); izinsiz bir rol dener veya rate limit
aşılırsa bot bunu **sessizce yutmaz**, kısa bir açıklama mesajı yazar.

**`@ai` bot kullanıcı**: sabit id `00000000-0000-4000-8000-00000000a1a1`
(`utils/constants.ts::AI_BOT_USER_ID`), `users.is_bot=true`, demo seeder'da
idempotent upsert edilir ve `#general`'a eklenir. Bu kullanıcı **asla** login
olamaz (`auth.service.ts` genel "Invalid email or password" hatasıyla
reddeder) ve admin user-management endpoint'leri (`PATCH`/`DELETE /users/:id`)
üzerinden **değiştirilemez/silinemez** (`403`).

---

## 4. Socket.IO sözleşmesi

### 4.1 Bağlantı

```js
const socket = io('http://<host>:3000', { auth: { token: accessToken } });
```

- Sunucu `io.use()` middleware'inde `token.service.ts::verifyAccessToken()` ile
  doğrular; geçersiz/eksikse bağlantı reddedilir (`connect_error`).
- Token ve hesabın durumu bağlantı kurulurken doğrulanır; durum her `message:send`'de yeniden okunur. Süresi dolmuş bir token ile
  yeniden bağlanma reddedilir; client'lar bu durumda refresh token ile yeni
  access token alıp **yeniden bağlanmalı**.
- **Bilinen kısıtlama**: kurulmuş bir bağlantı token süresi dolunca kapanmaz.
  Kullanıcı askıya alınır ya da silinirse sunucu bağlantılarını kapatır, kanaldan
  çıkarılırsa ilgili odadan çıkarır; rol değişikliği açık bağlantılara da hemen
  uygulanır.
- Hatalı bir payload ya da fonksiyon olmayan bir ack sunucuyu etkilemez
  (`sockets/onEvent.ts`); ack varsa `BAD_REQUEST` döner.
- Bağlantıda otomatik katılınan odalar: `user:{userId}` + o an üye olunan
  **her** `channel:{channelId}`. Bağlıyken bir kanala eklenen kullanıcı kanalın
  odasına yeniden bağlanmadan alınır.

### 4.2 Client → Server event'leri

| Event | Payload | Ack |
|---|---|---|
| `channel:join` | `{channelId}` | `{success:true, data:{channelId}}` veya `{success:false, error:{code,message}}` |
| `channel:leave` | `{channelId}` | aynı şekilde |
| `message:send` | `{channelId, body?, replyToMessageId?, tempId?}` | `{success, data:<message DTO>}` |
| `message:read` | `{channelId, lastReadMessageId}` | `{success, data:{channelId,userId,lastReadMessageId,readAt}}` |
| `typing:start` | `{channelId}` | **ack yok** |
| `typing:stop` | `{channelId}` | **ack yok** |

Ack formatı `sockets/ack.ts`'te merkezi: `{success:true,data}` /
`{success:false,error:{code,message}}` — REST zarfıyla aynı `code` değerleri.

### 4.3 Server → Client event'leri

| Event | Payload | Hedef oda |
|---|---|---|
| `message:new` | `{message, tempId?}` | `channel:{id}` |
| `message:updated` | `{message}` | `channel:{id}` |
| `message:deleted` | `{messageId, channelId}` | `channel:{id}` |
| `message:read` | `{channelId, userId, lastReadMessageId, readAt}` | `channel:{id}` (gönderen dahil herkese) |
| `typing` | `{channelId, userId, isTyping}` | `channel:{id}`, **gönderen hariç** (`socket.to()`) |
| `presence:update` | `{userId, status:'online'\|'offline', lastSeenAt}` | **TÜM bağlı client'lara** (`io.emit`) — kanal/organizasyon bazlı filtreleme yok, tasarım kararı: v1'de "kim kimin presence'ını görebilir" kısıtlaması yok |
| `notification:new` | `{notification}` | `user:{id}` |
| `reaction:added` | `{messageId, emoji, userId}` | `channel:{id}` |
| `reaction:removed` | `{messageId, emoji, userId}` | `channel:{id}` |
| `ticket:created` | `{ticket}` (tam ticket DTO'su) | **TÜM bağlı client'lara** (`io.emit`) |
| `ticket:updated` | `{ticket}` (tam ticket DTO'su) | **TÜM bağlı client'lara** (`io.emit`) |
| `ticket:deleted` | `{ticketId}` | **TÜM bağlı client'lara** (`io.emit`) |
| `ai:answer:start` | `{queryId, channelId?, messageId?, citations}` | `POST /ai/query`: `user:{callerId}`. `@ai` mention: `channel:{id}` + `user:{askerId}` |
| `ai:answer:delta` | `{queryId, delta}` | aynısı |
| `ai:answer:done` | `{queryId, answer, citations, messageId?}` | aynısı |
| `ai:answer:error` | `{queryId, code, message}` | aynısı |
| `ai:index:progress` | `{runId, status, filesProcessed, totalFiles, chunkCount}` | `user:{startedById}` — indexing sırasında periyodik yayınlanır, broadcast hatası run'ı asla başarısız etmez |

REST üzerinden mesaj oluşturma/güncelleme/silme de **aynı event'leri**
socket'e broadcast eder (`sockets/broadcast.ts` merkezi helper'ları
kullanılıyor) — yani bir client REST ile mesaj gönderirse, socket'e bağlı
diğer client'lar da gerçek zamanlı görür.

**Ticket event'leri** (`services/ticket.service.ts`'in create/update/
assign/status/delete yollarının hepsinden emit edilir) tickets'ın herhangi
bir kişiye-özel görünürlük kısıtlaması olmadığı için (§9.1) `presence:update`
ile aynı emsali izleyip **oda-bazlı değil, org-wide** (`io.emit`) broadcast
edilir — kanal/kullanıcı odalarına değil. Socket katmanı başlatılmamışsa
(örn. REST-only test ortamı) broadcast sessizce atlanır, kalıcı yazma asla
başarısız olmaz (`ticket.service.ts::safeBroadcast`, `notification.service.ts`'teki
aynı deseni izler).

### 4.4 Presence

- Bellek-içi `Map<userId, Set<socketId>>`, **tek process** (  Redis adapter yok, yatay ölçeklenmez).
- Bir kullanıcının son socket'i koptuğunda **8 saniyelik** grace period
  (`OFFLINE_GRACE_MS`) beklenir; bu süre içinde yeniden bağlanırsa (örn. token
  yenileme sonrası reconnect) "offline" hiç yayınlanmaz. Süre dolarsa
  `User.lastSeenAt` DB'ye yazılır ve `presence:update{status:'offline'}`
  yayınlanır.

### 4.5 Transport seçimi

Aynı Node.js prosesinde birden fazla `socket.io-client` bağlantısı açarken
`transports: ['websocket']` ile transport'u zorlamak, ikinci bağlantının
paketlerinin sunucuya ulaşmamasına yol açabiliyor. İstemciler varsayılan
negotiation'ı (`polling` → `websocket` upgrade) kullanmalı.

---

## 5. Dosya yükleme/indirme akışı

1. **Upload**: `POST /files` (`multipart/form-data`, alan adı `file`) →
   multer memory storage → `file-type` paketiyle magic-byte tespiti (declared
   Content-Type'a değil, gerçek byte'lara bakar; metin-benzeri formatlarda
   declared type'a fallback) → MinIO'ya `uploads/{userId}/{fileId}/{filename}`
   key'iyle yazılır → resimse (`image/*`) senkron 256×256 webp thumbnail
   üretilip `uploads/{userId}/{fileId}/thumbnail.webp` olarak ayrıca yazılır
   → `File` satırı `status:'ready'` ile oluşturulur.
2. **Download**: `GET /files/:id` → yetkilendirme (`authz.service.ts::assertCanAccessFile`,
   bkz. altta) → MinIO `presignedGetObject` (`SIGNED_URL_EXPIRY_SECONDS`,
   varsayılan 900sn) → `{url, expiresInSeconds, file}` JSON olarak döner.
   Client bu URL'e doğrudan GET atar (API'den geçmez).
3. **Attach**: Bir dosyayı bir kayda (mesaj/ticket/leave-request/meeting/avatar)
   bağlamak için ya upload isteğinde `attachableType`+`attachableId` gönderin
   ya da ayrıca `POST /files/:id/attach`.

### Dosya erişim yetkisi (`assertCanAccessFile`)

- Yükleyen kişi veya global `admin` → her zaman erişebilir.
- Aksi halde, dosyanın **herhangi bir** `FileAttachment` bağlantısı üzerinden
  erişim aranır:
  - `message` → o mesajın olduğu kanalın üyesi mi?
  - `leave_request` → sahibi mi, `hr`/`admin` mi?
  - `meeting` → katılımcı mı?
  - `ticket` → **kısıtlama yok** (ticket görünürlüğü zaten global)
  - `user_avatar` → **kısıtlama yok** (org-wide görünür)
- Bir dosyayı bir kayda bağlamak için de o dosyaya erişim gerekir (yoksa `403`).
- Hiçbir attachment yoksa (henüz hiçbir yere bağlanmamış "yetim" dosya) →
  sadece uploader/admin görebilir.

### İç ve dış MinIO adresi

```
MINIO_INTERNAL_ENDPOINT / MINIO_INTERNAL_PORT   → API'nin MinIO'ya gerçek I/O için kullandığı adres
MINIO_PUBLIC_ENDPOINT   / MINIO_PUBLIC_PORT     → presigned URL'lerin içine gömülen adres
```

Her şey tek makinede çalışıyorsa ikisi de `localhost:9000` olabilir
(`.env.example` varsayılanı). **Farklı makinelerden bağlanılacaksa `MINIO_PUBLIC_ENDPOINT`
API'yi çalıştıran makinenin LAN IP'sine ayarlanmalı**, yoksa diğer
bilgisayarlardaki client'lar indirilen presigned URL'lere ulaşamaz (`localhost`
kendi makinelerini işaret eder).

---

## 6. CORS ve ağ konfigürasyonu

- Express CORS ve Socket.IO CORS **aynı** `CORS_ORIGIN` env değişkeninden
  okunur (virgülle ayrılmış origin listesi).
- API `helmet()` ile güvenlik header'ları ekliyor (CSP, HSTS, vs. — varsayılan
  ayarlar).
- Rate limit: genel `/api/v1/*` → `RATE_LIMIT_MAX` istek / `RATE_LIMIT_WINDOW_MS`
  (varsayılan 300/dk); `/auth/login`,`/auth/register` →
  `AUTH_RATE_LIMIT_MAX` (varsayılan 10/dk), IP+email bileşik anahtarla; `/auth/refresh`
  aynı limitle IP+kullanıcı bazında. Login ve register
  ayrıca IP başına `AUTH_RATE_LIMIT_IP_MAX` (varsayılan 60/dk) ile sınırlıdır.
  `X-Forwarded-For` yalnızca `TRUST_PROXY_HOPS` > 0 ise dikkate alınır.
  `/health` rate-limitsiz.

---

## 7. Ortam değişkenleri (`.env.example`'da tam liste)

İstemcileri ilgilendirenler:

| Değişken | Amaç |
|---|---|
| `CORS_ORIGIN` | Web/Electron client'ların origin'i (virgülle ayrık liste) |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Sadece API'nin bilmesi gerekir, client'lara sızmamalı |
| `MINIO_PUBLIC_ENDPOINT` / `MINIO_PUBLIC_PORT` | Farklı makinelerden bağlanılacaksa LAN IP'ye göre ayarlanmalı (bkz §5) |
| `MAX_UPLOAD_SIZE_MB` | Client-side dosya boyutu ön-kontrolü için referans (varsayılan 25MB) |
| `SIGNED_URL_EXPIRY_SECONDS` | Presigned indirme URL'lerinin ömrü (varsayılan 900sn) |
| `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | İkisi de boşsa AI asistanı offline stub provider ile çalışır (bkz §3.12) — hiçbir endpoint bunu bloklamaz. Biri doluysa o sağlayıcı otomatik devreye girer (Claude öncelikli) |
| `AI_ALLOWED_ROLES` | AI asistanını kullanabilecek roller, virgülle ayrık (varsayılan `developer,sales,admin`) |
| `AI_INDEX_ROOT` | İndekslenecek repo kökü (varsayılan: bu repo'nun kökü, otomatik çözülür) |

---

## 8. Demo hesapları (seeder)

Tüm demo kullanıcıların şifresi `DEMO_USER_PASSWORD` değişkeninden gelir. Seeder
`NODE_ENV=production` iken çalışmaz.

| email | rol | departman |
|---|---|---|
| admin@crewdesk.local | admin | Engineering |
| hr@crewdesk.local | hr | Human Resources |
| dev1@crewdesk.local | developer | Engineering |
| dev2@crewdesk.local | developer | Engineering |
| sales1@crewdesk.local | sales | Sales |
| employee1@crewdesk.local | employee | Support |

Seed kanalları: `#general` (public, herkes üye), `#engineering` (private,
admin+dev1+dev2 üye). `#general`'da bir karşılama mesajı var.

**Departman manager'ları**: `Engineering`'in `managerId`'si
`dev1`'e ayarlı — dev1, dev2/admin'in leave request'lerinde 1. aşama
onaylayıcısı olur. `Sales`/`Human Resources`/`Support`'un manager'ı yok —
o departmanlardaki kullanıcıların talepleri oluşturmada otomatik
`manager_approved`'a atlar (bkz §3.8).

**Tickets/leave requests seed verisi**: 6 ticket (4 durumun hepsi, karışık
öncelik, bazıları atanmış bazıları değil), 5 leave request (`pending`,
2× `manager_approved`, `approved`, `rejected`) + `approved`/`rejected`
olanlar için tam `leave_request_reviews` audit trail'i, her kullanıcı için
içinde bulunulan yıla ait bir `leave_balances` satırı (`annual`, 20 gün
entitlement).

---

## 9. Tasarım kararları

### 9.1 Genel

- **Postgres host portu 5433**: makinede 5432'yi kullanan başka bir Postgres
  varsa çakışmasın diye. `DB_PORT` ile değiştirilebilir; `docker-compose.yml`
  aynı değişkeni okur.
- **ESM-only paketler** (`file-type`, `@huggingface/transformers`,
  `@google/genai`) CommonJS koddan dinamik `import()` ile yüklenir.
- **Refresh token hash'i SHA-256**: girdi zaten yüksek entropili bir JWT
  olduğu için bcrypt'in yavaşlığına gerek yok (`token.service.ts::hashRefreshToken`).
- **`User` modelinin `defaultScope`'u** `passwordHash`'i hariç tutar; login
  ayrı `withPassword` scope'unu kullanır.
- **Ticket ve meeting görünürlüğü kısıtlı değildir**: giriş yapmış her
  kullanıcı hepsini görebilir. Küçük bir şirketin iç aracı varsayımı.
- **`presence:update` tüm bağlı client'lara gider**, oda bazlı değildir.
- **`reactedByMe` yalnızca REST yanıtlarında doğrudur**; socket
  broadcast'lerinde her zaman `false` gelir (§3.6).
- **`unreadCount`/`lastMessage`** sayfa başına tek ham SQL sorgusuyla
  hesaplanır (`channel.service.ts::attachChannelListMeta()`) ve thread
  yanıtlarını (`replyToMessageId IS NOT NULL`) saymaz.
- **Mention formatı `<@uuid>`** istemcide ayrıştırılır; sunucu `body`'yi ham
  metin olarak saklar ve mention için bildirim üretmez. Tek istisna `@ai`
  botudur (§3.12).

### 9.2 İzin ve ticket

- **`GET /leave-calendar`, `/leave-requests` altında değildir**, çünkü farklı
  şekilde, redakte bir projeksiyon döner.
- **`leave_request_reviews.stage` zincirin hangi adımının tamamlandığını
  söyler**, karar verenin rolünü değil. `hr`/`admin` bir talebi `pending`
  iken onaylarsa kayıt yine `stage:'manager'` olur.
- **Yöneticisi olmayan departmanda** talep doğrudan `manager_approved` olur ve
  tüm `hr`/`admin` kullanıcılarına bildirim gider. Yönetici varsa yalnızca ona
  gider.
- **`LeaveBalance.remainingDays` yalnızca `annual` için hesaplanır**; diğer
  tiplerde `null`, yani "limit takibi yok" demektir.
- **Socket katmanı başlatılmamışsa** broadcast atlanır, kalıcı yazma başarısız
  olmaz (`ticket.service.ts::safeBroadcast`).
- **`manager_approved` enum migration'ının `down()`'ı no-op'tur**: Postgres
  enum değerleri geri alınamaz.

### 9.3 AI asistanı

- **Embedding'ler lokalde üretilir** (`Xenova/all-MiniLM-L6-v2`, 384 boyut),
  bu yüzden retrieval API anahtarı olmadan çalışır. Anahtar yalnızca cevap
  metninin üretimi için gerekir.
- **Sağlayıcılar tek arayüzün arkasındadır** (`services/ai/generation/`):
  Claude, Gemini ve offline stub. Stub da streaming, kalıcılık ve citation
  akışının tamamından geçer; yalnızca metnin kaynağı farklıdır.
- **`embedding`/`tsv` kolonları Sequelize attribute'u değildir** (Sequelize 6
  bu tipleri desteklemez); ham parametreli sorgularla erişilir.
- **`POST /ai/index` işi beklemez**: `beginIndexRun()` hızlı kısmı (409
  kontrolü, run satırı), `executeIndexRun()` uzun kısmı yapar. `npm run
  ai:index` ikisini sırayla bekler.
- **Aynı anda tek indeksleme**: kilit bir Postgres advisory lock'tur
  (`indexLock.ts`); API ile `npm run ai:index` aynı kilidi kullanır. Süreç
  yarıda ölürse Postgres kilidi bırakır, sonraki çalıştırma yarım kalan run'ı
  `failed` olarak işaretler.
- **`@ai` mention akışı `createMessage()` içinden değil**, broadcast'ten sonra
  controller ve socket handler'dan tetiklenir; mesaj servisi socket katmanından
  bağımsız kalır.
- **Sıralama**: `score = Σ1/(60+rank)` ile birleştir, top-K'ya indir, bitişik
  blokları birleştir, `AI_CONTEXT_MAX_CHARS` aşılırsa en düşük skorludan
  başlayarak düşür.
