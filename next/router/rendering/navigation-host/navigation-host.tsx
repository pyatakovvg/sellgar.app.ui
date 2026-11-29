'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import React from 'react';

import type { NavigationActivity } from '../../runtime/navigation-activity';

export function NavigationHost({ activity }: { readonly activity: NavigationActivity }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [pending, startTransition] = React.useTransition();
  const [request, setRequest] = React.useState<symbol | null>(null);

  React.useEffect(
    () =>
      activity.connect({
        currentUrl: () => window.location.href,
        navigate: (id, href, options) => {
          setRequest(id);
          startTransition(() => {
            const nextOptions = { scroll: options.scroll, transitionTypes: options.transitionTypes };
            if (options.replace) router.replace(href, nextOptions);
            else router.push(href, nextOptions);
          });
        },
      }),
    [activity, router],
  );

  React.useEffect(() => {
    if (!pending && request) activity.transportSettled(request);
  }, [activity, pending, request]);

  React.useEffect(() => {
    activity.locationChanged(pathname + (search ? `?${search}` : ''));
  }, [activity, pathname, search]);

  React.useEffect(() => {
    const pop = () => activity.beginNavigation(window.location.pathname + window.location.search);
    // Observe capture-phase history; page readiness also handles late event delivery.
    window.addEventListener('popstate', pop, { capture: true });
    return () => window.removeEventListener('popstate', pop, { capture: true });
  }, [activity]);

  return null;
}
