# D1 P — принятая схема фундамента F5

`TARGET_SCHEMA.sql` — точный DDL новой пустой базы, не миграция старой R8.
42 таблицы, 38 явных индексов, 18 триггеров. Применять только к пустой,
проверенной базе вместе с `bootstrap.sql` однократно.
Не добавлять P к миграциям 0001–0009: они оставлены для тестов R8.
Нельзя повторно применять bootstrap к действующей базе.

SHA-256 TARGET_SCHEMA.sql:
`95b5c6defa383d5494e08ac8574a8b9aac42a3222845199ac4565a0a73507d25`.

Worker использует binding DB к D1 helpy-service. Конфигурация не является
доказательством опубликованного Worker. Не выполнять создание, импорт,
переключение или удаление удалённой D1 в рамках CI.

Из корня репозитория, после установки зафиксированного Node/npm:

```sh
npm ci
npm run build
npm run worker:types:check --workspace @helpy/backend
npm run worker:typecheck --workspace @helpy/backend
npm run worker:build --workspace @helpy/backend
node --test apps/backend/test/p01-target.test.mjs
npm run worker:test --workspace @helpy/backend
```

Готовые SQL-планы (`queries.json` и `d1-plans.generated.ts`) находятся в
исходниках. Исторические исследовательские архивы P01 и инструменты
воспроизведения первоначальной генерации сохранены в локальной разработке,
не требуются для сборки и CI. Нативная квалификация workerd выполняется
на локальной D1, не против удалённой Cloudflare.
