import type { Metadata } from 'next';

import type * as Next from '../next';
import type * as ReactAdapter from '../react';

type Assert<TValue extends true> = TValue;

export type CompleteReactFacade = Assert<
  Exclude<keyof typeof ReactAdapter, keyof typeof Next> extends never ? true : false
>;
export type NoLegacyFacade = Assert<
  Extract<
    keyof typeof Next,
    | 'withRoute'
    | 'withModule'
    | 'withLayout'
    | 'getApplication'
    | 'NextNavigateServiceInterface'
    | 'PolicyBoundary'
    | 'Link'
  > extends never
    ? true
    : false
>;
export type NextApplicationProviders = Assert<
  'providers' extends keyof Next.ApplicationConfiguratorInterface ? true : false
>;
export type NextApplicationStates = Assert<'states' extends keyof Next.ApplicationConfiguratorInterface ? true : false>;
export type NextApplicationPage = Assert<'createApplicationPage' extends keyof typeof Next ? true : false>;
export type NextApplicationPageResult = Assert<
  Exclude<'Page' | 'generateMetadata', keyof ReturnType<typeof Next.createApplicationPage>> extends never ? true : false
>;
export type NextApplicationMetadata = Assert<
  ReturnType<ReturnType<typeof Next.createApplicationPage>['generateMetadata']> extends Promise<Metadata> ? true : false
>;
export type NextPlugin = Assert<'withRouting' extends keyof typeof Next ? true : false>;
