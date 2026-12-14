import type { NextConfig } from 'next';
export declare function withRouting(
  config: NextConfig,
  options: {
    readonly application: string;
    readonly projectDir?: string;
  },
): NextConfig;
