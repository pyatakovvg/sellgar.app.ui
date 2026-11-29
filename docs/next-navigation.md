# Next URL navigation

## Task contract

- Source: user-approved Next adapter navigation follow-up, 2026-11-29.
- Scope: `next/`, its public facade fixture and runtime tests; migrate Desktop consumers.
- Core source, core contracts/lifecycle, other renderer adapters and the route graph stay unchanged.
- Preserve prepared SSR HTML, one browser application, application features, public Next routing, query parameters and existing server error boundaries.
- Acceptance: Link and controller commands share one navigation activity; commands finish after Next transport and target module readiness; cancellation/errors/disposal do not strand waiters. Remove application navigation bridge, do not recreate it under a second owner.

## Public contract

Inject `NextNavigateServiceInterface` from `@sellgar/app/next` and call
`await navigation.to('/checkout/ABC', { replace: false, scroll: true })`.
The adapter registers this service automatically in the Next application scope.
`transitionTypes` are forwarded to the installed public Next router API.

The service accepts same-origin HTTP(S) URLs. An idle full same-URL call is a no-op;
hash-only changes use Next scrolling/history without a page-loading indicator.
Cross-origin links/downloads/new tabs remain native Link behavior.

The promise represents a **prepared framework page** (`withModule`), not just
`router.push`, a changed URL or the end of a React transition. A completed Next
transition without a target framework module rejects instead of waiting forever;
this includes native Next error/not-found pages. Next still owns their rendering.
No route error, URL, query secret or module exception is serialized by this API.

## One owner

`NavigationActivity` is application-scoped and supplies both the DI service and
the existing navigation context. Link retains its Next anchor/ref/prefetch and
native event behavior; after uncancelled `onNavigate`, the connected adapter
dispatches through the same public Next driver as controller commands.

The driver uses public `useRouter`/`useTransition`, and a URL observer composed
from `usePathname`/`useSearchParams`. Its null Suspense boundary contains only
the observer, never the prepared page. No private Next events/router internals,
timers, window-location assignment or second route runtime are used.

| Event                                                                    | Activity result                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Command/Link starts                                                      | Replace prior operation with framework interruption; show common page fallback |
| Target renders                                                           | Register target before waiting for parent layout activation                    |
| Next transition settles                                                  | Wait for registered target; reject if no framework page arrived                |
| Module becomes ready                                                     | Resolve when transport has also settled                                        |
| Target activation fails                                                  | Reject and clear fallback; Next renders its normal error boundary              |
| Another navigation/history action starts                                 | Interrupt older waiter; stale completion cannot finish the replacement         |
| Source module releases                                                   | Continue the application-owned operation                                       |
| Target releases before ready / driver disconnects / application disposes | Interrupt pending waiter and clean up leases                                   |

Cancellation uses the existing core interruption value, so source actions are
interrupted rather than reported as runtime failures. No core implementation is
modified. A navigation is deliberately not tied to the source action signal:
leaving that module aborts its action as a normal part of navigation.

## Error presentation

Next error boundaries remain the renderer contract. This change does not add
support for React declaration `Module.exception` / `Module.fallback` in Next.
Use application `components.fallback` for browser transitions. Do not catch a
server loader error and return successful exception JSX or rerun an SSR loader
just to make an error screen appear.

## Verification

Business tests belong to NavigationActivity and ModuleSession. They cover both
completion orders, cancellation, stale results, source/target disposal, driver
failure, same/hash/query URLs, history/redirect completion, isolated applications,
DI registration and core interruption classification. Browser acceptance must
also exercise the real Next driver and preparation, not infer it from these tests.

History can reconnect and activate its cached page before the browser host observes
`popstate`. An idle ready page updates the committed URL, so that late event does
not start a second preparation. Tests cover both history orderings.

Verified on 2026-11-29 with the production Desktop build and an isolated memory-only
HTTP/Socket.IO fixture: Link navigation, controller Cart → Checkout → Order,
Back/Forward and a server loader failure reaching Next's error screen without a
stranded common fallback. This is renderer acceptance, not backend/payment integration.

The Next/core/Desktop TypeScript checks, existing Next suite and storefront business
suite pass. Production Desktop build, scoped ESLint, Prettier and diff checks pass.
Full framework facade typecheck is limited in this Desktop checkout by missing
optional React Native peer packages; Native/Admin consumers were not rebuilt.
