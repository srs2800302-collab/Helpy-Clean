# F4: независимый локальный запуск

## Условия

Рабочий каталог команд, если не указано иное: корень репозитория.
Нужны версии из README и доступный через PATH локальный инструментарий.
CodeReview требуется только для локальной приёмки, не для runtime или GitHub CI.
Доказательства финальных прогонов: `docs/f4/evidence`.
При исходном аудите станция обнаруживала Android-телефон; в момент итоговой
упаковки adb не показывает устройств. Установка/испытание APK исполнителем не
выполнялись. Инструкция ниже не является доказательством физической проверки.

## Подготовка

```sh
npm ci
node -e "require('node:fs').mkdirSync('docs/f2/evidence', {recursive: true})"
npm run build
npm test
```

Contracts Dart: `dart pub get --enforce-lockfile`, `dart analyze --fatal-infos`,
`dart test` в `packages/contracts`. Mobile: `flutter pub get --enforce-lockfile`,
`flutter analyze --fatal-infos`, `flutter test` в `apps/mobile`.
Node fixture для Mobile tests уже собрана предыдущим `npm run build`.

Генерация общих DTO после изменения TS-контракта:

```sh
npm run build --workspace @helpy/contracts
node packages/contracts/scripts/generate-f3.mjs
```

После генерации выполнить `dart format lib test` в `packages/contracts`.
`node apps/backend/test/f4-fixtures.mjs` восстанавливает общую синтетическую
F4 fixture через настоящий цикл save/approve/publish, а не правкой Published.
`translate-f4-ui.mjs [ключи...]` сохраняет только кандидатов Google в доказательства,
не изменяя утверждённый каталог. После смысловой проверки ресурсы редактируются
явно; неоднозначные термины согласуются с владельцем. UiKey генерируется штатным
generate-f3.mjs из общего каталога. Обычная сборка и смена языка не обращаются
к внешнему переводчику. Согласованные 7 троек: `F4_OWNER_LOCALIZATION.md`.

## Испытательный Backend

```sh
NODE_ENV=test HELPY_F4_TEST_ONLY=true PORT=3000 node apps/backend/test/f4-preview.mjs
```

Сервер слушает только `127.0.0.1`; выводит JSON с портом и временными
opaque-сессиями `admin`, `catalog`, `content_approval`, `client`, `master`.
Это синтетические разрешения контролируемого AuthenticationPort,
не production-аккаунты и не будущая реализация управления Admin-местами.
Токены меняются при запуске и не сохраняются в source/storage. Данные тестовые,
процесс использует заменяемый тестовый репозиторий. D1/restart/concurrency
отдельно проверены реальными F3/F4 наборами. Без обоих test-флагов запуск запрещён.

Независимый production Node entry point `npm start --workspace @helpy/backend`
сохраняет `/health` и безопасный отказ без подключённого application/provider.
Production Worker использует прежние адаптеры F3/D1 и отклоняет защищённые
запросы без провайдера личности. Испытательная identity в него не импортируется.

## Admin

В другом терминале:

```sh
HELPY_BACKEND_URL=http://127.0.0.1:3000 npm run dev --workspace @helpy/admin
```

Адрес страницы выводит Vite. В браузере API остаётся относительным `/api`,
запросы идут через единый источник и серверный proxy. Для статического
production hosting соответствующая маршрутизация `/api` должна вести на
настроенный Backend через HTTPS; development proxy не является deployment.

Ввести временную сессию из локального тестового сервера. Проверить отказ с
invalid/client/master сессией, затем раздельные catalog/content_approval.
Выбрать глобус и пройти шесть направлений языка. Создать черновик из Published,
изменить TH/RU/EN, сохранить, проверить новую server sequence. Неполную
публикацию сервер отклоняет. Подтвердить эквивалентность языковых редакций,
согласовать набор и опубликовать. Конкурентное окно со старой sequence должно
получить конфликт и перечитать сервер, не перезаписывая первую правку.
Языковой редактор сохраняет несохранённый ввод при смене языка.
Во время команды или неопределённого сетевого исхода редактор явно заблокирован;
Retry повторяет тот же operationId. Refresh при конфликте сохраняет локальный
ввод для проверки; отдельная кнопка явно отменяет его и загружает серверную
редакцию. Смена сессии не может быть отменена запоздалым ответом.
Расширенная конфигурация форм доступна через структурированный редактор;
полноценные продуктовые конструкторы и Registry относятся к этапу 3.

## Предпросмотр R11

Из корня с Flutter/Node в PATH:

```sh
node apps/admin/scripts/build-preview.mjs
npm run build --workspace @helpy/admin
node tests/f4-shared-ui.mjs
node tests/f4-browser.mjs --preview --mobile
```

Сборка использует `lib/preview_main.dart`, общий Flutter UI и собственный
CanvasKit. Шрифты Noto Sans/Noto Sans Thai и OFL-лицензии находятся в
`apps/mobile/assets/fonts`; `prepare-fonts.mjs` проверяет точные SHA-256 при
восстановлении этих vendored ресурсов. Обычная сборка не скачивает шрифты.
Идентификатор `/preview/<hash>/` учитывает исходники, ресурсы, locks и SDK.
Vite переносит ровно текущую сборку в Admin/dist; каталог не включается в неё.

В Admin выбрать сохранённый черновик либо создать локальный. Навигация:
категория → услуга → действие/форма; отдельные вкладки контента и привязок.
Редактируются типизированные поля и один выбранный текст TH/RU/EN. JSON
оставлен только в закрытой дополнительной секции. Не сохранённый снимок явно
помечен; предпросмотр не утверждает и не публикует редакции.

Кнопка предпросмотра заново читает admin_catalog. Снимки содержат только
display projection, ключ/версию/sequence; iframe не получает токены/PII/заказы.
Доступ к DOM родителя, storage и полномочиям отсутствует.
После проверки source/origin передаётся одноразовый MessagePort; данные не
отправляются оконному WindowProxy и не доступны документу после навигации.
Контролы 390×844 и
320×568 переключают viewport. Изменения обновляют существующий движок.
Обычное закрытие очищает repository/Cubit/ответы/маршруты и ждёт подтверждение
отрисованного пустого состояния; затем скрывает пустой engine для повторного
открытия без новой загрузки ресурсов. При отсутствии clear-ack iframe уничтожается.
Logout, ошибка проверки доступа/сети, конфликт, навигация iframe и отзыв полномочия
при контрольном чтении уничтожают iframe/MessagePort. Во время открытого предпросмотра
контрольное чтение выполняется каждые 10 секунд; мгновенный push-отзыв не
заявляется. Следующее открытие всегда повторно проверяет доступ.

Штатные Vite dev/preview выставляют CORS и CSP для opaque sandbox и
Cache-Control immutable для versioned ресурсов, no-store для manifest.
При развёртывании статического Admin эти заголовки необходимо воспроизвести
на собственном HTTPS hosting: разрешить чтение `/preview/<hash>/` из opaque
sandbox, запретить connect вне этого versioned пути, не кешировать manifest
и API, сохранять immutable версии неизменяемыми. Deployment не выполнен и
не подменяется локальным Vite preview.

`f4-shared-ui.mjs` передаёт точный catalog.json в Chrome-тест как base64
compile-time input: у станционного SDK test asset channel JSON-загрузка
не завершалась. Это не меняет runtime-загрузку приложения; обе платформы
выполняют один тестовый исходник и одни виджеты. Зависшие попытки не PASS.

Автоматизированное повторение собранного Admin в установленном Chrome:

```sh
npm run build
node tests/f4-browser.mjs
node tests/f4-browser.mjs --mobile
```

Этот сценарий не требует ручной сессии; создаёт свой закрытый сервер, читает
временную сессию в памяти, завершает процессы и записывает screenshots/report.
Вариант `--mobile` требует восстановленных Flutter dependencies и дополнительно
проверяет получение этой же браузерной публикации настоящим Dart-клиентом.
Без флага это самостоятельный Chrome-прогон Node CI, не проверка Mobile.

## Android

Production release из `apps/mobile`:

```sh
flutter build apk --release --flavor production --dart-define=HELPY_API_URL=https://<адрес-backend>
```

`HELPY_API_URL` — URL origin без credentials/query/fragment. По умолчанию
допускается только HTTPS. Отсутствующая конфигурация диагностируется в UI.
Production signing и реальный deployment требуют отдельной настройки;
неподписанный production APK не выдаётся за готовый к установке продукт.

Устанавливаемая локальная release-конфигурация из `apps/mobile`:

```sh
flutter build apk --release --flavor localTest --dart-define=HELPY_LOCAL_TEST=true --dart-define=HELPY_API_URL=http://127.0.0.1:3000
```

Артефакт: `apps/mobile/build/app/outputs/flutter-apk/app-localtest-release.apk`.
Package: `org.helpy.helpy_mobile.localtest`, label: `Helpy Local Test`.
Release не debuggable, подписан локальным тестовым Android-ключом.
HTTP разрешён только его overlay-манифестом; production не наследует это разрешение.
Ключ не входит в репозиторий или доказательства. Все APK получены штатной сборкой.

При подключённом телефоне и уже запущенном тестовом Backend из корня:

```sh
adb devices -l
adb reverse tcp:3000 tcp:3000
adb install -r apps/mobile/build/app/outputs/flutter-apk/app-localtest-release.apk
adb shell am start -n org.helpy.helpy_mobile.localtest/org.helpy.helpy_mobile.MainActivity
```

Проверить реальную загрузку по сети, обе ознакомительные роли, все языки,
формы/карточки, предложение входа на защищённом действии. Изменить и опубликовать
текст и порядок через Admin; в уже запущенном APK обновить данные либо
вернуть приложение на передний план. Ожидается новая редакция без пересборки.
Остановить Backend, повторить refresh: ожидается сообщение об ошибке и прежняя
успешная конфигурация. Возобновить Backend и повторить. Смена языка должна
немедленно менять UI и ранее загруженные тексты, не вызывать перевод.

Для окончательной сетевой проверки production release нужны реальный HTTPS
endpoint, правильная подпись и установка на устройство. Проверка manifest,
реальный Dart HTTP integration и localTest APK не подменяют этот шаг.

## Повтор приёмки

С настроенными PATH/JAVA_HOME/ANDROID_HOME и локальным CodeReview:

```sh
node tests/f4-verification.mjs acceptance
node tests/f4-clean-checkout.mjs
```

Первая команда проверяет текущий кандидат; вторая создаёт чистый временный
локальный Git clone с исходными файлами кандидата, восстанавливает зависимости
и повторяет весь набор с phase=regression. Checkout размещён в игнорируемой
`.f4-checkout-*` внутри разрешённой CodeReview области, затем удаляется.
Глобальные SDK/пакетные caches допустимы; build outputs и local.properties
из рабочей копии не переносятся. Исходные 75 F3 операций входят в оба прогона.
