# AGENTS.md

## Структура

- Общего каталога `src` нет.
- `core`, `react`, `native` и `fsm` — entrypoint-части одного package.
- `shared` — внутренние общие renderer bindings с явными owner facades;
  не public entrypoint и не зависимость core.
- Общая декларация и композиция application features описаны в
  [shared/application/feature/README.md](shared/application/feature/README.md).
- Public imports определяются только `package.json#exports`; deep imports
  запрещены.
- Внутри entrypoint код сначала группируется по framework-домену (`router`,
  `application`, `module`), затем по роли (`declaration`, `runtime`, `service`),
  затем по конкретному owner. Implementation-файлы непосредственно в корне
  entrypoint запрещены.
- Каждый конкретный owner имеет локальный facade-файл; public entrypoint явно
  выбирает из owner facades только публичный контракт.
- Самостоятельный owner импортируется через его каталог. Путь к локальному
  `index.ts`/`index.tsx` никогда не указывается напрямую; конкретный
  implementation-файл разрешено импортировать только изнутри того же owner.
- Внутренняя структура создаётся вместе с реализацией, а не заранее.
- Общий каталог тестов не используется; тест принадлежит конкретному owner.

## Границы

- `@sellgar/app` является единственным источником framework runtime и разделён
  на core, renderer adapters и router bridges.
- Если RFC явно не фиксирует semantic delta, сохраняются согласованные публичный
  контракт, порядок lifecycle, ownership, error handling и cleanup.
- Core не импортирует React, React DOM, React Router или React Native.
- FSM Widget declarations и renderer используют общий core widget runtime;
  lifecycle и preload описаны в [fsm/widget/README.md](fsm/widget/README.md).
- Renderer adapter использует один core lifecycle и не создаёт второй runtime.
- Router bridge реализует core navigation ports и не владеет logical navigation
  state.
- Renderer-specific declarations, hosts, hooks и presentation types не попадают
  в core source и core `.d.ts`.
- Entry points не импортируют private implementation друг друга через package
  boundary; общий код принадлежит core или явному shared owner.
- Единственный Next runtime — `@sellgar/app/next`; структура и SSR-контракт —
  [next/README.md](next/README.md). Прежние файловые декларации, layout policy и
  параллельные browser/routing entrypoints удалены.
- Next-фабрики подключают Notification/UserRequest через `@sellgar/app/next`.
  Их декларации доступны серверной подготовке, presentation layers имеют
  `use client`. Не подключать общий React-entrypoint в серверную фабрику Next.
- Next OverlayLayerHost владеет приоритетами изолированных web-слоёв:
  frame < modal < notification. Не полагаться на порядок порталов в DOM и не
  исправлять приоритет слоя z-index внутри feature или Modal кита. При изменении
  hosts/styles запускать style-contract regression из test:next и browser-сценарий
  после смены сессии, описанный в next/README.md.

## Проверка

- `yarn workspaces list --json` показывает `@sellgar/app`;
- TypeScript разрешает все объявленные entrypoints;
- Prettier и `git diff --check` проходят;
- Framework typecheck проходит для полного facade и отдельно для core.
- Admin UI и Mobile Shop проходят свои consumer build/typecheck.

## Синхронизация зеркал runtime

- `tiyn-app` и `sellgar.app.ui` поддерживают общую реализацию, public contracts
  и regression-тесты. При переносе объединять изменения обоих пакетов.
- Различаются имя package, self-imports и соответствующие примеры документации.
- Сохраняются редирект анонимной корневой навигации на вход,
  `LayoutViewProps.kind` и приоритет слоя уведомлений.
- Не копировать `.git`, `node_modules`, кеши и generated output между пакетами.
