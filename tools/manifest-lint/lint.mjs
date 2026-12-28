import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;
const TABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;
const IDENT_TOKEN_RE = /^[a-z][a-z0-9._-]{0,79}$/;
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9_]{0,62}$/;
const UNSAFE_NAME_CHARS_RE = /[&<>]/;
const MIGRATION_NAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;
const CODE_EXT_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const OFFLINE_MODES = new Set(['none', 'read', 'queue', 'full']);
const SETTING_TYPES = new Set(['boolean', 'string', 'number']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile() && CODE_EXT_RE.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function unwrapExpr(node) {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function evalLiteral(rawNode) {
  const node = unwrapExpr(rawNode);
  if (!node) return { ok: false };
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { ok: true, value: node.text };
  }
  if (ts.isNumericLiteral(node)) {
    return { ok: true, value: Number(node.text) };
  }
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return { ok: true, value: -Number(node.operand.text) };
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { ok: true, value: false };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { ok: true, value: null };
  if (ts.isArrayLiteralExpression(node)) {
    const arr = [];
    for (const el of node.elements) {
      const parsed = evalLiteral(el);
      if (!parsed.ok) return { ok: false };
      arr.push(parsed.value);
    }
    return { ok: true, value: arr };
  }
  if (ts.isObjectLiteralExpression(node)) {
    const obj = {};
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop)) return { ok: false };
      const key = ts.isIdentifier(prop.name)
        ? prop.name.text
        : ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name)
          ? prop.name.text
          : null;
      if (key === null) return { ok: false };
      const parsed = evalLiteral(prop.initializer);
      if (!parsed.ok) return { ok: false };
      obj[key] = parsed.value;
    }
    return { ok: true, value: obj };
  }
  return { ok: false };
}

function extractManifestObject(filePath) {
  const sourceText = readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath),
  );
  const constants = new Map();
  let targetExpr = null;

  const visitTop = (stmt) => {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          constants.set(decl.name.text, decl.initializer);
          const init = unwrapExpr(decl.initializer);
          if (
            ts.isCallExpression(init) &&
            ts.isIdentifier(init.expression) &&
            init.expression.text === 'defineDock' &&
            init.arguments[0]
          ) {
            const arg = unwrapExpr(init.arguments[0]);
            if (ts.isObjectLiteralExpression(arg)) {
              for (const prop of arg.properties) {
                if (
                  ts.isPropertyAssignment(prop) &&
                  ts.isIdentifier(prop.name) &&
                  prop.name.text === 'manifest'
                ) {
                  targetExpr = prop.initializer;
                }
              }
            }
          }
        }
      }
    } else if (ts.isExportAssignment(stmt)) {
      targetExpr = stmt.expression;
    }
  };

  for (const stmt of sf.statements) visitTop(stmt);

  if (targetExpr) {
    const unwrapped = unwrapExpr(targetExpr);
    if (ts.isIdentifier(unwrapped) && constants.has(unwrapped.text)) {
      targetExpr = constants.get(unwrapped.text);
    }
  } else {
    for (const [name, expr] of constants) {
      if (name === 'manifest' || name.endsWith('Manifest')) {
        targetExpr = expr;
        break;
      }
    }
  }

  if (!targetExpr) return { error: 'could not find manifest object literal in manifest.ts' };
  const evaluated = evalLiteral(targetExpr);
  if (!evaluated.ok || typeof evaluated.value !== 'object' || evaluated.value === null) {
    return { error: 'manifest must be a statically analyzable object literal' };
  }
  return { manifest: evaluated.value };
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((item) => typeof item === 'string');
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validateManifest(folderName, manifest) {
  const problems = [];
  const label = `docks/${folderName}/manifest.ts`;

  if (typeof manifest.id !== 'string' || !DOCK_ID_RE.test(manifest.id)) {
    problems.push(`${label}: id must be a lowercase slug`);
  } else if (manifest.id !== folderName) {
    problems.push(`${label}: id "${manifest.id}" must match folder name "${folderName}"`);
  }

  if (
    typeof manifest.number !== 'number' ||
    !Number.isInteger(manifest.number) ||
    manifest.number < 1
  ) {
    problems.push(`${label}: number must be a positive integer`);
  }

  if (
    typeof manifest.name !== 'string' ||
    manifest.name.trim().length === 0 ||
    manifest.name.trim().length > 80
  ) {
    problems.push(`${label}: name must be a non-empty string up to 80 chars`);
  } else if (UNSAFE_NAME_CHARS_RE.test(manifest.name)) {
    problems.push(`${label}: name must not contain &, <, or > (L-053)`);
  }

  if (!isStringArray(manifest.screens)) {
    problems.push(`${label}: screens must be an array of strings`);
  }

  const effectiveId = typeof manifest.id === 'string' ? manifest.id : folderName;
  const tablePrefix = `dk_${effectiveId.replace(/-/g, '_')}_`;
  if (!isStringArray(manifest.tables)) {
    problems.push(`${label}: tables must be an array of strings`);
  } else {
    for (const table of manifest.tables) {
      if (!TABLE_NAME_RE.test(table) || !table.startsWith(tablePrefix)) {
        problems.push(`${label}: table "${table}" must start with "${tablePrefix}"`);
      }
    }
  }

  if (!isPlainObject(manifest.capabilities)) {
    problems.push(`${label}: capabilities must be an object with provides and requires`);
  } else {
    const { provides, requires } = manifest.capabilities;
    if (!isStringArray(provides) || !isStringArray(requires)) {
      problems.push(`${label}: capabilities.provides and requires must be string arrays`);
    } else {
      const seen = new Set();
      for (const cap of provides) {
        if (!IDENT_TOKEN_RE.test(cap))
          problems.push(`${label}: invalid provided capability "${cap}"`);
        if (seen.has(cap)) problems.push(`${label}: duplicate provided capability "${cap}"`);
        seen.add(cap);
      }
      for (const cap of requires) {
        if (!IDENT_TOKEN_RE.test(cap))
          problems.push(`${label}: invalid required capability "${cap}"`);
        if (seen.has(cap)) {
          problems.push(`${label}: dock cannot require capability "${cap}" that it provides`);
        }
      }
    }
  }

  if (!isStringArray(manifest.requiresDocks)) {
    problems.push(`${label}: requiresDocks must be an array of dock ids`);
  } else {
    for (const req of manifest.requiresDocks) {
      if (!DOCK_ID_RE.test(req)) problems.push(`${label}: invalid requiresDocks entry "${req}"`);
      if (req === effectiveId) problems.push(`${label}: dock cannot require itself`);
    }
  }

  if (
    !isPlainObject(manifest.events) ||
    !isStringArray(manifest.events.sends) ||
    !isStringArray(manifest.events.consumes)
  ) {
    problems.push(`${label}: events must have sends and consumes string arrays`);
  }

  if (!isPlainObject(manifest.settings)) {
    problems.push(`${label}: settings must be an object`);
  } else {
    for (const [key, setting] of Object.entries(manifest.settings)) {
      if (!SETTING_KEY_RE.test(key)) problems.push(`${label}: invalid setting key "${key}"`);
      if (
        !isPlainObject(setting) ||
        typeof setting.label !== 'string' ||
        setting.label.trim().length === 0 ||
        !SETTING_TYPES.has(setting.type) ||
        typeof setting.default !== setting.type
      ) {
        problems.push(`${label}: setting "${key}" must have label, type, and matching default`);
      }
    }
  }

  if (!Array.isArray(manifest.setupQuestions)) {
    problems.push(`${label}: setupQuestions must be an array`);
  } else if (manifest.setupQuestions.length > 3) {
    problems.push(
      `${label}: at most 3 setup questions allowed (got ${manifest.setupQuestions.length})`,
    );
  } else {
    for (const q of manifest.setupQuestions) {
      if (
        !isPlainObject(q) ||
        typeof q.key !== 'string' ||
        !SETTING_KEY_RE.test(q.key) ||
        typeof q.prompt !== 'string' ||
        q.prompt.trim().length === 0
      ) {
        problems.push(`${label}: each setup question needs a valid key and prompt`);
      }
    }
  }

  if (
    !isPlainObject(manifest.offline) ||
    !OFFLINE_MODES.has(manifest.offline.mode) ||
    typeof manifest.offline.qrSupported !== 'boolean'
  ) {
    problems.push(`${label}: offline must have valid mode and boolean qrSupported`);
  }

  if (
    !isPlainObject(manifest.behaviour) ||
    typeof manifest.behaviour.alone !== 'string' ||
    manifest.behaviour.alone.trim().length === 0 ||
    typeof manifest.behaviour.whenOff !== 'string' ||
    manifest.behaviour.whenOff.trim().length === 0
  ) {
    problems.push(`${label}: behaviour must define non-empty alone and whenOff strings`);
  }

  return problems;
}

function extractModuleSpecifiers(filePath) {
  const sourceText = readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath),
  );
  const specifiers = [];

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const arg0 = node.arguments[0];
      const isImportCall = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequireCall = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (
        (isImportCall || isRequireCall) &&
        (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0))
      ) {
        specifiers.push(arg0.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return specifiers;
}

function isForbiddenDockPackage(specifier) {
  if (specifier === '@flicker/dock-sdk' || specifier.startsWith('@flicker/dock-sdk/')) {
    return false;
  }
  return specifier.startsWith('@flicker/dock-');
}

function checkCrossDockImport(rootDir, docksDir, dockId, filePath, specifier) {
  const relFile = relative(rootDir, filePath).replaceAll('\\', '/');
  if (isForbiddenDockPackage(specifier)) {
    return `${relFile}: forbidden cross-dock import "${specifier}" (Rule 2)`;
  }
  if (specifier.startsWith('.')) {
    const resolved = resolve(dirname(filePath), specifier);
    const relToDocks = relative(docksDir, resolved).replaceAll('\\', '/');
    if (relToDocks && !relToDocks.startsWith('..')) {
      const targetDock = relToDocks.split('/')[0];
      if (targetDock && targetDock !== dockId) {
        return `${relFile}: forbidden relative import into dock "${targetDock}" via "${specifier}" (Rule 2)`;
      }
    }
  } else {
    const match = /(?:^|\/)docks\/([a-z0-9-]+)(?:\/|$)/.exec(specifier);
    if (match && match[1] !== dockId) {
      return `${relFile}: forbidden cross-dock import "${specifier}" (Rule 2)`;
    }
  }
  return null;
}

/** Lints all docks under `<rootDir>/docks` for manifest rules, migrations, and cross-dock imports. */
export function lintDocks(rootDir = REPO_ROOT) {
  const docksDir = join(rootDir, 'docks');
  const problems = [];
  const docks = [];

  if (!existsSync(docksDir)) return { problems, docks };

  const entries = readdirSync(docksDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const seenNumbers = new Map();
  const seenCapabilities = new Map();

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === '__fixtures__') {
      continue;
    }
    const dockId = entry.name;
    const dockDir = join(docksDir, dockId);

    const pkgPath = join(dockDir, 'package.json');
    if (!existsSync(pkgPath)) {
      problems.push(`docks/${dockId}: missing package.json`);
    } else {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      for (const section of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ]) {
        const deps = pkg[section];
        if (!isPlainObject(deps)) continue;
        for (const depName of Object.keys(deps)) {
          if (isForbiddenDockPackage(depName)) {
            problems.push(
              `docks/${dockId}/package.json: forbidden dock dependency "${depName}" in ${section} (Rule 2)`,
            );
          }
        }
      }
    }

    const manifestPath = join(dockDir, 'manifest.ts');
    if (!existsSync(manifestPath)) {
      problems.push(`docks/${dockId}: missing manifest.ts`);
    } else {
      const parsed = extractManifestObject(manifestPath);
      if (parsed.error) {
        problems.push(`docks/${dockId}/manifest.ts: ${parsed.error}`);
      } else {
        const manifestProblems = validateManifest(dockId, parsed.manifest);
        problems.push(...manifestProblems);
        const { number, name, capabilities } = parsed.manifest;
        if (typeof number === 'number' && Number.isInteger(number) && number >= 1) {
          const prev = seenNumbers.get(number);
          if (prev) {
            problems.push(
              `docks/${dockId}/manifest.ts: dock number ${number} already used by "${prev}"`,
            );
          } else {
            seenNumbers.set(number, dockId);
          }
        }
        if (isPlainObject(capabilities) && isStringArray(capabilities.provides)) {
          for (const cap of capabilities.provides) {
            const prev = seenCapabilities.get(cap);
            if (prev) {
              problems.push(
                `docks/${dockId}/manifest.ts: capability "${cap}" already provided by "${prev}"`,
              );
            } else {
              seenCapabilities.set(cap, dockId);
            }
          }
        }
        docks.push({ id: dockId, name: typeof name === 'string' ? name : dockId });
      }
    }

    const migDir = join(dockDir, 'db', 'migrations');
    if (existsSync(migDir) && statSync(migDir).isDirectory()) {
      const numbers = new Set();
      for (const file of readdirSync(migDir).sort()) {
        if (file === '.gitkeep') continue;
        const match = MIGRATION_NAME_RE.exec(file);
        if (!match) {
          problems.push(`docks/${dockId}/db/migrations/${file}: invalid migration name`);
          continue;
        }
        if (numbers.has(match[1])) {
          problems.push(`docks/${dockId}/db/migrations: duplicate migration number ${match[1]}`);
        }
        numbers.add(match[1]);
      }
    }

    for (const filePath of walkFiles(dockDir)) {
      for (const specifier of extractModuleSpecifiers(filePath)) {
        const problem = checkCrossDockImport(rootDir, docksDir, dockId, filePath, specifier);
        if (problem) problems.push(problem);
      }
    }
  }

  return { problems, docks };
}

function main() {
  const { problems, docks } = lintDocks(REPO_ROOT);
  if (problems.length > 0) {
    console.error(`Dock manifest lint failed:\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`manifest-lint: ${docks.length} dock(s) ok`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
