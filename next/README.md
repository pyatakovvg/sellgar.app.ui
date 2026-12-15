# Next renderer and SSR

`@sellgar/app/next` is the single Next adapter. It contains an independent copy
of the React renderer and adds request-scoped SSR preparation and hydration.
Core owns optional state transfer; the adapter enables it only for SSR sessions.

## Ownership

- `application`, `router`, `module`, `widget`, `layout`, `controller`, `features`
  and the other renderer domains contain the copied renderer.
- `router/bridge/route-bridge` bridges the initial request and browser history to
  core. The browser bridge delegates to the copied web bridge.
- `application/rendering/application-page` owns `createApplicationPage()` and server preparation.
- `application/rendering/routing-host` restores the prepared renderer for SSR
  and hydration, then owns its browser lifetime.
- `application/runtime/ssr-lifecycle` releases request-owned applications after
  the response. It stores cleanup callbacks, never shared applications/sessions.
- `plugin/config/with-routing` connects the application factory and separates
  server and client entrypoints. It does not scan business routes.

There is no legacy ModuleSession, NavigationActivity, file-route scanner,
withModule/withLayout, Next navigation service or layout-owned policy engine.
There are no alternate `next/browser` or `next/routing` implementations/exports.

## Usage

```ts
// next.config.ts
import { withRouting } from '@sellgar/app/next';
export default withRouting(nextConfig, {
  application: './src/application/desktop.application.ts',
});

// app/[[...path]]/page.tsx
import { createApplicationPage } from '@sellgar/app/next';
const applicationPage = createApplicationPage();
export const dynamic = 'force-dynamic';
export const { generateMetadata } = applicationPage;
export default applicationPage.Page;
```

The adapter declares the metadata function as Promise<Metadata>. The page exports
that property directly without repeating its type or wrapping the function.

Next retains the document layout, request/response handling and SSR entrypoint.
The application owns Router/Route configuration, policies, tokens and layouts.
Route policies work without a layout. Controllers use core NavigateService and
RouteQueryService; internal anchors use the renderer's typed NavLink.

The factory receives ApplicationFactoryContext and supplies its routerBridge to
`new Application({ routerBridge })`. The host proxy passes the trusted URL using
NEXT_REQUEST_URL_HEADER from `@sellgar/app/next/request`.

## Preparation and hydration

Each HTTP request prepares an isolated core application and runs route policies
and loaders. SSR captures serializable configured application states, metadata
and all active controller loader results. Request headers/cookies/service objects
must not be serialized. RSC and Client SSR have separate application instances;
only the prepared snapshot crosses their compiled boundaries.

The page passes the snapshot as a JSON string. The host parses it once for a
prepared rendering session, including retries caused by Suspense. Core consumers
restore their state during normal construction, before application initializers.
See [core transfer](../core/runtime/transfer/README.md) for identity and payload rules.

Hydration builds the same renderer tree. Initial loader results restore once
inside core preparation; subsequent actions, navigation and revalidation call
the real controllers. Mismatched controllers fail preparation.
The copied RouterHost/ModuleHost own fallback, exceptions and nested routers.
Overlay portals mount after hydration to keep initial server/browser trees equal.
Their stacking order is explicit: route frames are below modals, and notifications
are above both. Session-driven route replacement must not change this order.
Layer priority belongs to `OverlayLayerHost`, not to feature views or kit dialogs.
Every layer is an isolated stacking context with a numeric priority; DOM insertion
order and a nested component's z-index must not determine the order of layers.
`test:next` checks the compiled SCSS priorities and isolation after route-host
replacement and all portal insertion orders. These style-contract checks supplement
the browser scenario: sign out on an offer, add an item without reloading, verify
the dialog is visible, cancel, reopen it, and navigate to sign-in.

Core owns policy redirects and saved navigation. SSR renders the screen selected
by core without an HTTP redirect. The snapshot retains the original request URL;
hydration replays it in core and applies the selected URL through browser history.
The browser bridge applies its initial commit after the host hydration effects,
so Next's initial history write cannot overwrite the core-selected address.
The same core instance restores the saved route after sign-in. URL fragments
remain browser-owned because HTTP does not send them to the server.

## Consolidation contract

Source: the tested standalone routing adapter and React renderer copy.
Target: the sole canonical `@sellgar/app/next` facade and domain-based `next/` tree.
Remove the superseded implementation, prototype, exports and transform tests.
Retain/adapt provider, state, SSR isolation, cleanup, core navigation, policy and
fallback behavior tests. Core changes are limited to the optional transfer runtime;
the original React renderer and other repositories remain outside this change.

Verification: `yarn typecheck:next`, `yarn test:next`, storefront typecheck/tests,
production build, direct URL/filter/navigation/auth-policy browser checks.


`ApplicationRequestInterface` предоставляет адаптерам host только контекст транспорта
текущего экземпляра (server и headers). Next runtime устанавливает его автоматически
до композиции приложения; bindings остаются обычными регистрациями без factory closures.
Заголовки и cookie не входят в transfer/snapshot. Browser instance получает пустые headers.

Authentication probes use RequestExecutor with `sessionBound: false`: their expected
401 reaches the initializer without starting recovery of an existing session.
Default protected-request recovery remains unchanged, including the unknown phase.
