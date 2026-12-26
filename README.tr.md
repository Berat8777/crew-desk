# CrewDesk

[English](README.md) | **Türkçe**

[![CI](https://github.com/Berat8777/crew-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/Berat8777/crew-desk/actions/workflows/ci.yml)

Küçük bir şirket için iç çalışma alanı: ekip sohbeti, ticket panosu, izin
onayları ve kod tabanı hakkındaki soruları yanıtlayan bir yapay zeka asistanı.
Web, masaüstü ve mobil istemciler tek bir API'yi kullanır. Production için
sıkılaştırılmadı (bkz. [Sınırlamalar](#sınırlamalar)).

| Thread, mention ve tepkilerle sohbet | Ticket panosu |
|---|---|
| ![Thread, mention ve tepkilerle sohbet](docs/screenshots/chat.png) | ![Ticket panosu](docs/screenshots/board.png) |
| **Ekip izin takvimi** | **İndekslenmiş kodda arama** |
| ![Ekip izin takvimi](docs/screenshots/calendar.png) | ![İndekslenmiş kodda arama](docs/screenshots/ai.png) |

## Ne yapar

- **Sohbet** — herkese açık ve özel kanallar, grup DM'leri, thread'ler, tepkiler, dosya paylaşımı, arama, okunmamış sayıları, yazıyor ve çevrimiçi göstergeleri.
- **Ticket'lar** — öncelik, atama ve yorum destekli, canlı güncellenen Kanban panosu.
- **İzin** — iki aşamalı onay (departman yöneticisi, ardından İK), bakiye ve ekip takvimi.
- **Yönetim** — kullanıcılar, departmanlar ve beş rol: `admin`, `hr`, `developer`, `sales`, `employee`.
- **Yapay zeka asistanı** — indekslenmiş bir depo hakkındaki soruları dosya ve satır göstererek yanıtlar. Kendi sayfasında ya da sohbette `@ai` yazarak kullanılır.

## Mimari

| Klasör | Görevi | Teknoloji |
|---|---|---|
| [`api/`](api) | REST API, Socket.IO event'leri, iş kuralları | Express 5, Sequelize, PostgreSQL + pgvector, MinIO |
| [`web/`](web) | Ana istemci | Vue 3, Pinia, Vite |
| [`packages/design-system/`](packages/design-system) | `web/`'in kullandığı bileşenler ve tasarım token'ları | Vue 3 |
| [`desktop/`](desktop) | Web derlemesinin kabuğu: tepsi simgesi, yerel bildirimler | Electron |
| [`mobile/`](mobile) | Biyometrik kilitli sohbet istemcisi | Expo, React Native |

Bakmaya değer birkaç karar:

- Refresh token'lar tek kullanımlıktır. Kullanılmış bir token tekrar gelirse oturum ailesinin tamamı iptal edilir; eşzamanlı yenilemeler satır kilidiyle sıraya girer.
- REST ve Socket.IO aynı servisleri kullanır; yetki kuralları tek yerdedir (`api/src/services/authz.service.ts`).
- Asistan, vektör aramasını ve tam metin aramasını reciprocal rank fusion ile birleştirir. Embedding'ler yerelde üretilir; cevaplar Claude'dan, Gemini'den ya da API anahtarı yoksa çevrimdışı stub'dan gelir.

API sözleşmesi [`api/CONTRACT.md`](api/CONTRACT.md), tasarım notları [`api/docs/architecture.md`](api/docs/architecture.md) dosyasındadır.

## Kurulum

Node.js 22.12 veya üzeri ve Docker gerekir.

```bash
git clone https://github.com/Berat8777/crew-desk.git
cd crew-desk
cp api/.env.example api/.env
cp web/.env.example web/.env
```

`api/.env` içindeki `change-me` değerlerini değiştirin. Docker Compose,
veritabanı ve MinIO bilgilerini aynı dosyadan okur. Ardından Postgres ve
MinIO'yu başlatın:

```bash
npm install
npm run services:up
```

API'yi http://localhost:3000 adresinde başlatın:

```bash
cd api
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

İkinci bir terminalde web istemcisini http://localhost:5173 adresinde başlatın:

```bash
cd web
npm run dev
```

`admin@crewdesk.local`, `hr@crewdesk.local`, `dev1@crewdesk.local`,
`dev2@crewdesk.local`, `sales1@crewdesk.local` veya `employee1@crewdesk.local`
ile, `api/.env` içinde belirlediğiniz `DEMO_USER_PASSWORD` değerini kullanarak
giriş yapın.

**Yapay zeka asistanı:** depoyu indekslemek için `api/` içinde bir kez
`npm run ai:index` çalıştırın. Gerçek cevaplar için `ANTHROPIC_API_KEY` ya da
`GEMINI_API_KEY` tanımlayın; anahtar yoksa stub, bulunan bölümleri döndürür.

**Diğer istemciler:** [`desktop/README.md`](desktop/README.md) dosyasına bakın.
Mobil için `mobile/.env.example` dosyasını `mobile/.env` olarak kopyalayın,
sonra `mobile/` içinde `npm install` ve `npm start` çalıştırın.

**Başka makinelerden erişim:** `api/.env` içindeki `MINIO_PUBLIC_ENDPOINT` ve
`CORS_ORIGIN` değerlerini, istemcilerin `.env` dosyalarında da API adreslerini
sunucunun LAN adresine göre ayarlayın.

## Testler

```bash
cd api
npm test
```

129 entegrasyon testi gerçek Postgres ve MinIO üzerinde, her çalıştırmada yeniden
oluşturulan ayrı bir veritabanında çalışır. Kimlik doğrulama, yetkilendirme,
kanal ve mesajlar, dosyalar, izin onayları, ticket'lar, soketler ve güvenlik
kontrolleri kapsanır. İstemcilerde tip kontrolü vardır, otomatik test yoktur.

## Sınırlamalar

- Çevrimiçi durumu ve hız sınırları bellekte tutulur; yalnızca tek API süreci çalışabilir.
- Production kurulumu yoktur: organizasyon ve ilk admin, production'da çalışmayı reddeden demo seed'den gelir.
- API'ye erişebilen herkes `employee` olarak kaydolabilir. Davet ya da e-posta doğrulaması yoktur.
- Giriş yapmış her kullanıcı tüm ticket'ları görebilir, panoda taşıyabilir ve atayabilir. Düzenleme yalnızca oluşturana, atanana ve adminlere açıktır.
- Açık bir soket, access token süresi dolunca kapanmaz. Kullanıcı askıya alınır ya da silinirse kapanır; hesabın durumu her istekte, bağlantıda ve gönderilen mesajda yeniden kontrol edilir.
- Yıllık izin, kayıtlı izin hakkıyla karşılaştırılır ama bu hakkı girecek ekran henüz yok: o yıl için `leave_balances` satırı yoksa kontrol yapılmaz.
- Web istemcisi token'ları `localStorage`'da saklar.
- Mobil yalnızca sohbeti kapsar; uzak push bildirimleri API'ye bağlı değildir.
- Masaüstü kurulum paketi derlenmedi ve denenmedi.
- `npm audit`, `minio`, `sequelize-cli` ve Expo'nun henüz uyumlu düzeltmesi olmayan bağımlılıklarında hâlâ uyarı veriyor.

## Lisans

ISC
