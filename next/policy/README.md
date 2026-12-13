# Policy boundaries in the Next adapter

`Module` and `Layout` imported from `@sellgar/app/next` accept `canMatch`,
`canActivate`, `canAction` and `onForbidden`. Policies, typed configuration,
result handlers and dependency injection use the existing core `PolicyRunner`.
Core and React/Native declarations remain unchanged.

```tsx
import { Layout } from '@sellgar/app/next';
import { RequireAuthenticatedSessionPolicy } from './require-authenticated-session.policy';
import { PrivateLayoutView } from './private-layout.view';

@Layout({
  view: PrivateLayoutView,
  canMatch: [RequireAuthenticatedSessionPolicy],
  onForbidden: { redirectTo: '/sign-in' },
})
export class PrivateLayout {}
```

The Next segment exports `withLayout(() => import('./private-layout'))` as usual.
The compiler records the actual Next layout ancestry; route groups therefore
provide isolated zones without introducing a second route tree. Public pages
outside that layout stay public. An anonymous-only layout uses another policy
and redirects authenticated visitors to the application's chosen public URL.
A module can declare its own boundary with the same options.

## Execution

| Operation                             | Phases                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| Server preparation                    | `canMatch` → `canActivate` → core provider/loader lifecycle |
| Browser hydration                     | `canMatch` → `canActivate` → core hydration lifecycle       |
| Revalidation                          | `canMatch` → `canActivate` → core revalidation              |
| Controller action through `useSubmit` | `canMatch` → `canAction` → core action                      |

Each phase traverses the layout ancestry from parent to child. A child's
preparation or action rechecks its ancestors even when Next preserves their
browser instances. An ancestor uses its own scoped params, props and bindings.
Module bindings and controller instances are resolved by core activation before
checking policies; provider initialization/preparation and loaders start only
after access is allowed. Constructors must not perform data loading.

Policies receive `NextPolicyContext`: the core runtime context with `params`
and `props`, resolved from the owning module scope. Session validity and its
trusted preparation remain owned by the application's session integration.
The adapter neither infers authentication from a UUID nor implements token
verification. A transported loader snapshot is not an authorization decision:
browser policies execute again against the browser's prepared application.
An aborted check cannot start a loader, action or redirect when it resolves.

`canMatch` here checks an already selected Next entry. It does not participate
in core router candidate probing. `canActivate` runs on preparation and
revalidation; it does not run before actions. Direct synchronous controller
method calls retain their existing contract and are not converted to async
actions. Use core method guards where required. API authorization still belongs
to the gateway/service; these boundaries do not replace it.

## Outcomes

- `continue` permits the next policy/phase.
- `forbidden` rejects execution. If the rejecting boundary has
  `onForbidden.redirectTo`, Next renders its native redirect with replacement
  history. Only application-relative URLs beginning with `/` are accepted.
- Without `onForbidden`, preparation denial remains an exception handled by the Next error
  boundary. An action denial rejects the submit and keeps the active module mounted. It does not promise an HTTP 403 or enable experimental Next APIs.
- `not-found` renders Next's native `notFound()` result.
- Policy exceptions retain the existing core error path. They do not use the
  forbidden redirect, so an unavailable session backend is not treated as an
  anonymous visitor.
- Core token-based `redirect` and `redirect-to-saved-location` decisions are
  rejected as unsupported: Next has URL routing, not a core `RouteToken` graph.
  This API does not add a saved-return-location mechanism.

Next navigation functions run in the render boundary, outside `PolicyRunner`,
after failed server preparation releases its module session. Browser rejection
publishes to the module host so navigation is also performed during rendering,
not from an effect or an unhandled async callback. No policy objects, tokens or
failure decisions are serialized into the RSC loader snapshot.

## Verification

The existing `test:next` command includes boundary integration tests in
`module/runtime/module-session/module-session.test.ts`: phase ordering, DI,
ancestor params, denied loaders/actions, revalidation, hydration, error/abort
behavior and native Next redirect/not-found mapping. Existing lifecycle,
StrictMode, cleanup and navigation tests remain in place.
