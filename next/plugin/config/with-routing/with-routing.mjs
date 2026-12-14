import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** No file-system route scanner or root-layout transform: the application declares its Router. */
export function withRouting(config = {}, options = {}) {
  const project = path.resolve(options.projectDir ?? process.cwd());
  const alias = (file) => './' + path.relative(project, file).split(path.sep).join('/');
  if (typeof options.application !== 'string') throw new Error('withRouting requires an application factory module.');
  const application = path.resolve(project, options.application);
  if (!existsSync(application)) throw new Error('withRouting requires an application factory module.');
  const client = fileURLToPath(new URL('../../../entry/client/index.ts', import.meta.url));
  const node = fileURLToPath(new URL('../../../entry/node/index.mjs', import.meta.url));
  const transform = fileURLToPath(new URL('./runtime-entry.cjs', import.meta.url));
  const identities = fileURLToPath(
    new URL('../../transform/transfer-identities/transfer-identities.cjs', import.meta.url),
  );
  const root = path.resolve(config.turbopack?.root ?? project);
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existing = config.turbopack?.rules ?? {};
  const wildcard = existing['*'];
  const rules = wildcard ? (Array.isArray(wildcard) ? [...wildcard] : [wildcard]) : [];
  rules.push({
    condition: { path: new RegExp('(^|/)' + escape(path.relative(root, node).split(path.sep).join('/')) + '$') },
    loaders: [transform],
  });
  rules.push({
    condition: { all: [{ path: /\.[cm]?[jt]sx?$/ }, { not: { path: /(^|\/)node_modules\// } }] },
    loaders: [{ loader: identities, options: { rootDir: root } }],
  });
  return {
    ...config,
    turbopack: {
      ...config.turbopack,
      root,
      resolveAlias: {
        ...config.turbopack?.resolveAlias,
        'sellgar-next-routed-application': alias(application),
        'sellgar-next-routed-client-entry': alias(client),
      },
      rules: { ...existing, '*': rules },
    },
  };
}
