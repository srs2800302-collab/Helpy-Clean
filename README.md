# Helpy

Новая независимая реализация Helpy.

## Статус

F1–F4 приняты владельцем.

F4 R11 — Flutter, Admin, управляемый каталог услуг
и изолированный интерактивный предпросмотр.

Станционная и ручная приёмка завершены 29.11.2026.
Реальные внешние интеграции и физические
эксплуатационные испытания выполняются отдельно.

## Документы

- `docs/00_DEVELOPMENT_PLAN.md` — порядок разработки;
- `docs/01_ARCHITECTURE_PRINCIPLES.md` — архитектурные инварианты;
- `docs/02_REFERENCE_POLICY.md` — правила использования старой реализации;
- `docs/03_REQUIREMENTS_AUTHORITY.md` — иерархия источников требований;
- `docs/foundation/F1_SCOPE.md` — границы F1.
- `docs/foundation/F1_IMPLEMENTATION.md` — структура, решения и команды F1;
- `docs/foundation/F1_REPORT.md` — технический отчёт и ограничения проверки.
- `docs/HELPY_F4_FLUTTER_ADMIN_CONTRACT.md` — утверждённый контракт F4 R11;
- `docs/f4/F4_ACCEPTANCE.md` — итоговое заключение по F4;
- `docs/f4/F4_RUNBOOK.md` — независимый запуск и испытание APK.

## Инструменты

- Git;
- Node.js `26.13.1`, npm `11.20.0`;
- Flutter `3.50.0` stable, Dart `3.14.0`;
- Temurin JDK 21 и Android SDK для Android build. Android bytecode остаётся JVM 17.

Пути установки инструментов определяются окружением, а не репозиторием.
Станционные launchers и CodeReview не являются зависимостями CI Helpy.

## Восстановление И Проверки

Из корня репозитория:

```sh
npm ci
node -e "require('node:fs').mkdirSync('docs/f2/evidence', {recursive: true})"
npm run verify
```

В `packages/contracts`:

```sh
dart pub get --enforce-lockfile
dart format --output=none --set-exit-if-changed lib test
dart analyze --fatal-infos
dart test
```

В `apps/mobile`:

```sh
flutter pub get --enforce-lockfile
dart format --output=none --set-exit-if-changed lib test
flutter analyze --fatal-infos
flutter test
flutter build apk --debug --flavor production
```

Все lock files входят в состав проекта. GitHub Actions самостоятельно
устанавливает toolchains, выполняет проверки и Android debug build.
Факт успешного запуска CI до публикации не заявляется.
HTTP-интеграционные Mobile tests используют Node fixture из `apps/backend`.
До `flutter test` нужен `npm run build` из корня, как предусмотрено в CI.

## Независимый Запуск

После `npm ci` и `npm run build`:

```sh
npm start --workspace @helpy/backend
npm run dev --workspace @helpy/admin
```

Backend: `http://127.0.0.1:3000/health`. Runtime-параметры: `HOST`, `PORT`.
Admin: адрес выводится Vite при запуске. Каталог доступен только после серверной
проверки сессии и полномочий. `HELPY_BACKEND_URL` задаёт цель единого `/api` proxy
Vite для локального запуска/preview. В production `/api` обслуживается Backend
через маршрутизацию единого HTTPS-источника. Статическая сборка не хранит токен.
Без провайдера аутентификации производственный Backend безопасно отказывает
в защищённых операциях. Испытательный запуск описан отдельно в runbook.

Интерактивный предпросмотр R11 собирается отдельно командой
`node apps/admin/scripts/build-preview.mjs` перед сборкой Admin. Он использует
общие Flutter-компоненты и загружается только после кнопки в защищённом Admin.
Подробности изоляции, ресурсов и заголовков hosting: `docs/f4/F4_RUNBOOK.md`.

Mobile запускается из `apps/mobile` с `--flavor production` и
`--dart-define=HELPY_API_URL=https://<адрес-backend>` на настроенном устройстве.
Адрес не имеет станционного fallback. Без него приложение показывает ошибку
конфигурации, но запускается независимо. Язык выбирается в Mobile и Admin независимо.

Production APK собирается командой `flutter build apk --release --flavor production`
с настроенным HTTPS API. Production signing/deployment не подменены тестовыми.
Отдельный устанавливаемый `localTest` release использует тестовую подпись и
изолированный manifest; подробности и ограничения находятся в runbook.

## Рабочий цикл

`диагностика → реализация → независимые проверки → доказательный отчёт → приёмка владельцем`

Без явной приёмки владельца этап или пакет не считается завершённым.
