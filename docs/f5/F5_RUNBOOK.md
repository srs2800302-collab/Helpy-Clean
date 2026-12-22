# F5 — воспроизводимые проверки из чистого checkout

Требуются Node 26.13.1, npm 11.20.0, Flutter 3.50.0, Dart 3.14.0,
Temurin JDK 21, Android SDK и Chrome/Firefox. Версии и команды CI:
`.github/workflows/verify.yml`.

```sh
npm ci
mkdir -p docs/f2/evidence
npm run verify
npm run worker:types:check --workspace @helpy/backend
npm run worker:typecheck --workspace @helpy/backend
npm run worker:build --workspace @helpy/backend
npm run worker:test --workspace @helpy/backend
```

Dart: restore, format, analyze, test в packages/contracts.
Flutter: restore, format, analyze, test в apps/mobile.
После этого shared UI, Flutter preview, Admin build и браузерные проверки
выполняются командами workflow. Полученные APK и Admin dist — артефакты
проверки. Локальные отчёты тестов не добавляются в исходники.

Путь production APK: `apps/mobile/build/app/outputs/flutter-apk/`.
Для работы с реальной системой потребуется настроить HTTPS API через
HELPY_API_URL и продуктовую подпись. Сборка LocalTest служит только для
автоматических/изолированных испытаний. Production Admin использует
относительный /api; статический dist не является самостоятельным сервером.

Схема и границы D1: [D1 P](../../apps/backend/d1-target/README.md).
CI не публикует Worker, не создаёт D1 и не выполняет операции с облачной
базой. Аутентификация и внешняя эксплуатационная квалификация относятся
к F6. Секреты, реальные учётные данные и ключи подписи не попадают в Git.
