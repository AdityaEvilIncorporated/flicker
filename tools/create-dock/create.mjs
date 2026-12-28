import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;
const UNSAFE_NAME_CHARS_RE = /[&<>]/;

function toPascal(id) {
  return id
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join('');
}

function toCamel(id) {
  const pascal = toPascal(id);
  return pascal ? pascal[0].toLowerCase() + pascal.slice(1) : id;
}

/** Validates dock generator arguments and returns normalized values. */
export function validateArgs({ id, number, name }) {
  if (typeof id !== 'string' || !DOCK_ID_RE.test(id)) {
    throw new Error('Dock id must be a lowercase slug (e.g. table-map)');
  }
  const num =
    typeof number === 'string' ? (/^[1-9]\d*$/.test(number) ? Number(number) : NaN) : number;
  if (!Number.isInteger(num) || num < 1) {
    throw new Error('Dock number must be a positive integer');
  }
  if (typeof name !== 'string') {
    throw new Error('Dock name is required');
  }
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 80) {
    throw new Error('Dock name must be 1 to 80 characters');
  }
  if (UNSAFE_NAME_CHARS_RE.test(trimmed)) {
    throw new Error('Dock name must not contain &, <, or > (L-053)');
  }
  return { id, number: num, name: trimmed };
}

/** Generates a complete standalone dock skeleton under `<rootDir>/docks/<id>`. */
export function createDock({ rootDir = REPO_ROOT, id, number, name }) {
  const valid = validateArgs({ id, number, name });
  const dockDir = join(rootDir, 'docks', valid.id);
  if (existsSync(dockDir)) {
    throw new Error(`Dock already exists: docks/${valid.id}`);
  }

  const camel = toCamel(valid.id);
  const pascal = toPascal(valid.id);
  const escapedName = JSON.stringify(valid.name);

  for (const sub of ['api', 'ui', 'db/migrations', 'tests']) {
    mkdirSync(join(dockDir, sub), { recursive: true });
  }

  const pkg = {
    name: `@flicker/dock-${valid.id}`,
    private: true,
    type: 'module',
    exports: {
      '.': './api/index.ts',
      './manifest': './manifest.ts',
      './ui': './ui/index.tsx',
    },
    scripts: {
      typecheck: 'tsc && tsc -p tsconfig.ui.json',
    },
    dependencies: {
      '@flicker/db': 'workspace:*',
      '@flicker/dock-sdk': 'workspace:*',
      '@flicker/schemas': 'workspace:*',
      '@flicker/station': 'workspace:*',
      '@flicker/ui': 'workspace:*',
      'drizzle-orm': '0.45.4',
      hono: '5.0.6',
      zod: '4.6.7',
    },
    peerDependencies: {
      react: '19.3.1',
    },
    devDependencies: {
      '@flicker/config': 'workspace:*',
      '@types/react': '19.3.4',
      react: '19.3.1',
      vitest: '5.1.2',
    },
  };

  writeFileSync(join(dockDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(
    join(dockDir, 'tsconfig.json'),
    `${JSON.stringify(
      {
        extends: '@flicker/config/tsconfig.node.json',
        include: ['manifest.ts', 'api', 'db', 'tests'],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dockDir, 'tsconfig.ui.json'),
    `${JSON.stringify(
      {
        extends: '@flicker/config/tsconfig.web.json',
        compilerOptions: { types: [] },
        include: ['ui'],
      },
      null,
      2,
    )}\n`,
  );

  writeFileSync(
    join(dockDir, 'manifest.ts'),
    `import type { DockManifest } from '@flicker/dock-sdk';

export const ${camel}Manifest = {
  id: '${valid.id}',
  number: ${valid.number},
  name: ${escapedName},
  screens: [],
  tables: [],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  events: {
    sends: [],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Runs independently without other docks.',
    whenOff: 'New writes return 403; existing records stay readable.',
  },
} as const satisfies DockManifest;
`,
  );

  writeFileSync(join(dockDir, 'db/migrations/.gitkeep'), '');

  writeFileSync(
    join(dockDir, 'api/index.ts'),
    `import { defineDock } from '@flicker/dock-sdk';
import { ${camel}Manifest } from '../manifest';

export const ${camel}Dock = defineDock({
  manifest: ${camel}Manifest,
  registerRoutes(app, deps) {
    app.get('/status', (c) => {
      deps.getSession(c);
      return c.json({ dockId: '${valid.id}', state: deps.getState(c) });
    });
  },
  async openItems() {
    return [];
  },
});
`,
  );

  writeFileSync(
    join(dockDir, 'ui/index.tsx'),
    `import { Empty } from '@flicker/ui';

export function ${pascal}View() {
  return <Empty title=${escapedName}>Dock screen ready to build.</Empty>;
}
`,
  );

  writeFileSync(
    join(dockDir, 'tests/dock.test.ts'),
    `import { describe, expect, test } from 'vitest';
import { ${camel}Dock } from '../api/index';

describe('${valid.id} dock', () => {
  test('manifest is valid', () => {
    expect(${camel}Dock.manifest.id).toBe('${valid.id}');
  });
});
`,
  );

  writeFileSync(
    join(dockDir, 'README.md'),
    `# ${valid.name} (\`${valid.id}\`)

Dock number ${valid.number}. Table prefix: \`dk_${valid.id.replace(/-/g, '_')}_\`.

## Behaviour

- Alone: runs independently without other docks.
- Switched off: writes are blocked (\`403\`); existing records stay readable (\`200\`).

## Next steps

1. Add numbered SQL migrations under \`db/migrations/\` and call \`SELECT app.protect('...')\`.
2. Add \`separationProblems\`, \`schemaDrift\`, \`isolationProblems\`, and \`runDockMatrix\` checks in \`tests/dock.test.ts\`.
3. Run \`pnpm docks:lint\` and \`node tools/dock-matrix-test/run.mjs ${valid.id}\`.
`,
  );

  return dockDir;
}

function main() {
  const [id, number, name] = process.argv.slice(2);
  if (!id || !number || !name) {
    console.error('Usage: pnpm create:dock <id> <number> "<Name>"');
    process.exit(1);
  }
  const dir = createDock({ id, number, name });
  console.log(`Created dock at ${dir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Failed to create dock');
    process.exit(1);
  }
}
