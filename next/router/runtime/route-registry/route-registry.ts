import { getRouteDefinition, type RouteDeclaration } from '../../../../core/router/declaration/route';
import { getRouterDefinition, type RouterDeclaration } from '../../../../core/router/declaration/router';

/** Stable declaration paths identify modules across the two application instances. No class crosses RSC. */
export function collectRouteEntries(router: RouterDeclaration) {
  const entries = new Map<string, RouteDeclaration>();
  const visit = (routes: readonly RouteDeclaration[], prefix: string) => {
    routes.forEach((route, index) => {
      const id = prefix + index;
      entries.set(id, route);
      const definition = getRouteDefinition(route);
      visit(definition.routes, id + '.');
      definition.routing.forEach((child, childIndex) =>
        visit(getRouterDefinition(child).routes, id + ':' + childIndex + '.'),
      );
    });
  };
  visit(getRouterDefinition(router).routes, '');
  return entries;
}
