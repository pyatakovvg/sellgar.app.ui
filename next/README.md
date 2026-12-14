# Next renderer and SSR

`@sellgar/app/next` is the single Next adapter. It contains an independent copy
of the React renderer and adds request-scoped SSR preparation and hydration.
The original `core`, `react` and `shared` sources are unchanged.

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

Hydration builds the same renderer tree. Initial loader results replay once
inside core preparation; subsequent actions, navigation and revalidation call
the real controllers. Missing state or mismatched controllers fail preparation.
The copied RouterHost/ModuleHost own fallback, exceptions and nested routers.
Overlay portals mount after hydration to keep initial server/browser trees equal.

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
fallback behavior tests. Do not change core/react/shared or migrate other repos.

Verification: `yarn typecheck:next`, `yarn test:next`, storefront typecheck/tests,
production build, direct URL/filter/navigation/auth-policy browser checks.
