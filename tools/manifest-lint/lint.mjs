import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { sqlTokens } from '../../packages/db/src/migrate.ts';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;
const RESERVED_DOCK_IDS = new Set(['switches']);
const TABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;
const IDENT_TOKEN_RE = /^[a-z][a-z0-9._-]{0,79}$/;
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9_]{0,62}$/;
const UNSAFE_NAME_CHARS_RE = /[&<>]/;
const MIGRATION_NAME_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;
const CODE_EXT_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const STYLE_EXT_RE = /\.css$/;
const TSCONFIG_NAME_RE = /^tsconfig.*\.json$/;
const OFFLINE_MODES = new Set(['none', 'read', 'queue', 'full']);
const SETTING_TYPES = new Set(['boolean', 'string', 'number']);
/** An exact or ^/~ version. Git, web and path sources could bring in another dock. */
const VERSION_RE = /^[~^]?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const MANIFEST_KEYS = new Set([
  'id',
  'number',
  'name',
  'screens',
  'tables',
  'capabilities',
  'requiresDocks',
  'usesDocks',
  'events',
  'settings',
  'setupQuestions',
  'offline',
  'behaviour',
]);
const CAPABILITY_KEYS = new Set(['provides', 'requires']);
const EVENT_KEYS = new Set(['sends', 'consumes']);
const SETTING_KEYS = new Set(['label', 'type', 'default']);
const QUESTION_KEYS = new Set(['key', 'prompt', 'required', 'choices']);
const OFFLINE_KEYS = new Set(['mode', 'qrSupported']);
const BEHAVIOUR_KEYS = new Set(['alone', 'whenOff']);

const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const validChoices = (choices) =>
  Array.isArray(choices) &&
  choices.length >= 2 &&
  choices.every(
    (c) => isPlainObject(c) && Object.keys(c).length === 2 && isText(c.value) && isText(c.label),
  );

function byCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function isInsideDir(parentReal, childReal) {
  const rel = relative(parentReal, childReal);
  return rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function walkFiles(rootDir, dockDir, realDockDir, dir, problems) {
  const results = [];
  const entries = readdirSync(dir).sort(byCodeUnit);
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const stat = lstatSync(full);
    const relFile = relative(rootDir, full).replaceAll('\\', '/');
    if (stat.isSymbolicLink()) {
      problems.push(`${relFile}: forbidden symlink inside dock directory (Rule 2)`);
      continue;
    }
    if (!isInsideDir(realDockDir, realpathSync(full))) {
      problems.push(`${relFile}: path escapes dock directory (Rule 2)`);
      continue;
    }
    if (stat.isDirectory()) {
      results.push(...walkFiles(rootDir, dockDir, realDockDir, full, problems));
    } else if (stat.isFile() && (CODE_EXT_RE.test(name) || STYLE_EXT_RE.test(name))) {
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
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current))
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

function checkUnknownKeys(obj, allowed, label, context, problems) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      problems.push(`${label}: unknown key "${key}" in ${context}`);
    }
  }
}

function validateManifest(folderName, manifest) {
  const problems = [];
  const label = `docks/${folderName}/manifest.ts`;
  checkUnknownKeys(manifest, MANIFEST_KEYS, label, 'manifest', problems);

  if (typeof manifest.id !== 'string' || !DOCK_ID_RE.test(manifest.id)) {
    problems.push(`${label}: id must be a lowercase slug`);
  } else if (RESERVED_DOCK_IDS.has(manifest.id)) {
    problems.push(`${label}: id "${manifest.id}" is reserved`);
  } else if (manifest.id !== folderName) {
    problems.push(`${label}: id "${manifest.id}" must match folder name "${folderName}"`);
  }

  if (
    typeof manifest.number !== 'number' ||
    !Number.isSafeInteger(manifest.number) ||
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
  } else {
    for (const screen of manifest.screens) {
      const trimmed = screen.trim();
      if (trimmed.length === 0 || trimmed.length > 80) {
        problems.push(`${label}: screen name must be 1 to 80 chars`);
      }
    }
  }

  const effectiveId = typeof manifest.id === 'string' ? manifest.id : folderName;
  const prefix = tablePrefix(effectiveId);
  if (!isStringArray(manifest.tables)) {
    problems.push(`${label}: tables must be an array of strings`);
  } else {
    const seenTables = new Set();
    for (const table of manifest.tables) {
      if (!TABLE_NAME_RE.test(table) || !table.startsWith(prefix)) {
        problems.push(`${label}: table "${table}" must start with "${prefix}"`);
      }
      if (seenTables.has(table)) {
        problems.push(`${label}: duplicate table "${table}"`);
      }
      seenTables.add(table);
    }
  }

  if (!isPlainObject(manifest.capabilities)) {
    problems.push(`${label}: capabilities must be an object with provides and requires`);
  } else {
    checkUnknownKeys(manifest.capabilities, CAPABILITY_KEYS, label, 'capabilities', problems);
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

  for (const [key, verb] of [
    ['requiresDocks', 'require'],
    ['usesDocks', 'use'],
  ]) {
    const named = manifest[key] ?? (key === 'usesDocks' ? [] : undefined);
    if (!isStringArray(named)) {
      problems.push(`${label}: ${key} must be an array of dock ids`);
      continue;
    }
    const seen = new Set();
    for (const id of named) {
      if (!DOCK_ID_RE.test(id)) problems.push(`${label}: invalid ${key} entry "${id}"`);
      if (id === effectiveId) problems.push(`${label}: dock cannot ${verb} itself`);
      if (seen.has(id)) problems.push(`${label}: duplicate ${key} entry "${id}"`);
      seen.add(id);
    }
  }
  if (isStringArray(manifest.requiresDocks) && isStringArray(manifest.usesDocks)) {
    for (const id of manifest.usesDocks.filter((used) => manifest.requiresDocks.includes(used))) {
      problems.push(`${label}: "${id}" is in requiresDocks, so leave it out of usesDocks`);
    }
  }

  if (!isPlainObject(manifest.events)) {
    problems.push(`${label}: events must have sends and consumes string arrays`);
  } else {
    checkUnknownKeys(manifest.events, EVENT_KEYS, label, 'events', problems);
    if (!isStringArray(manifest.events.sends) || !isStringArray(manifest.events.consumes)) {
      problems.push(`${label}: events must have sends and consumes string arrays`);
    } else {
      for (const ev of [...manifest.events.sends, ...manifest.events.consumes]) {
        if (!IDENT_TOKEN_RE.test(ev)) {
          problems.push(`${label}: invalid event token "${ev}"`);
        }
      }
    }
  }

  if (!isPlainObject(manifest.settings)) {
    problems.push(`${label}: settings must be an object`);
  } else {
    for (const [key, setting] of Object.entries(manifest.settings)) {
      if (!SETTING_KEY_RE.test(key)) problems.push(`${label}: invalid setting key "${key}"`);
      if (!isPlainObject(setting)) {
        problems.push(`${label}: setting "${key}" must have label, type, and matching default`);
        continue;
      }
      checkUnknownKeys(setting, SETTING_KEYS, label, `settings.${key}`, problems);
      const validNumber = setting.type !== 'number' || Number.isFinite(setting.default);
      if (
        typeof setting.label !== 'string' ||
        setting.label.trim().length === 0 ||
        setting.label.trim().length > 120 ||
        !SETTING_TYPES.has(setting.type) ||
        typeof setting.default !== setting.type ||
        !validNumber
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
    const seenKeys = new Set();
    for (const q of manifest.setupQuestions) {
      if (!isPlainObject(q)) {
        problems.push(`${label}: each setup question needs a valid key and prompt`);
        continue;
      }
      checkUnknownKeys(q, QUESTION_KEYS, label, 'setupQuestions', problems);
      if (
        typeof q.key !== 'string' ||
        !SETTING_KEY_RE.test(q.key) ||
        typeof q.prompt !== 'string' ||
        q.prompt.trim().length === 0 ||
        q.prompt.trim().length > 200 ||
        (q.required !== undefined && typeof q.required !== 'boolean')
      ) {
        problems.push(`${label}: each setup question needs a valid key and prompt`);
      } else if (seenKeys.has(q.key)) {
        problems.push(`${label}: duplicate setup question key "${q.key}"`);
      } else if (q.choices !== undefined && !validChoices(q.choices)) {
        problems.push(`${label}: setup question "${q.key}" needs two or more choices, in words`);
      } else {
        seenKeys.add(q.key);
      }
    }
  }

  if (!isPlainObject(manifest.offline)) {
    problems.push(`${label}: offline must have valid mode and boolean qrSupported`);
  } else {
    checkUnknownKeys(manifest.offline, OFFLINE_KEYS, label, 'offline', problems);
    if (
      !OFFLINE_MODES.has(manifest.offline.mode) ||
      typeof manifest.offline.qrSupported !== 'boolean'
    ) {
      problems.push(`${label}: offline must have valid mode and boolean qrSupported`);
    }
  }

  if (!isPlainObject(manifest.behaviour)) {
    problems.push(`${label}: behaviour must define non-empty alone and whenOff strings`);
  } else {
    checkUnknownKeys(manifest.behaviour, BEHAVIOUR_KEYS, label, 'behaviour', problems);
    if (
      typeof manifest.behaviour.alone !== 'string' ||
      manifest.behaviour.alone.trim().length === 0 ||
      manifest.behaviour.alone.trim().length > 240 ||
      typeof manifest.behaviour.whenOff !== 'string' ||
      manifest.behaviour.whenOff.trim().length === 0 ||
      manifest.behaviour.whenOff.trim().length > 240
    ) {
      problems.push(`${label}: behaviour must define non-empty alone and whenOff strings`);
    }
  }

  return problems;
}

function isStringLiteralNode(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
}

function staticMemberName(node) {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  if (ts.isElementAccessExpression(node)) {
    const arg = unwrapExpr(node.argumentExpression);
    if (isStringLiteralNode(arg)) return arg.text;
  }
  return null;
}

function isImportMetaNode(node) {
  const unwrapped = unwrapExpr(node);
  return (
    ts.isMetaProperty(unwrapped) &&
    unwrapped.keywordToken === ts.SyntaxKind.ImportKeyword &&
    unwrapped.name.text === 'meta'
  );
}

/**
 * Every file a stylesheet names: `@import`, Tailwind's `@source`, `@reference`, `@config` and
 * `@plugin`, `composes: a from`, and `url()`.
 */
function extractStyleReferences(sourceText) {
  const specifiers = new Set();
  const add = (text) => {
    const spec = text.trim();
    // `url(x/../../peer)` is relative too, even without a leading dot.
    const bare = !/^(?:\.|\/|@|[a-z][a-z0-9+.-]*:)/i.test(spec);
    // `/logo.svg` is an address on the site, not a file here.
    if (spec.startsWith('/') && !/(?:^|\/)(?:docks|\.\.)\//.test(spec)) return;
    if (spec) specifiers.add(bare && spec.includes('../') ? `./${spec}` : spec);
  };
  // Quoted text first, so that `/*` in a string does not start a comment.
  const tokens = /"((?:\\[^]|[^"\\\n])*)"|'((?:\\[^]|[^'\\\n])*)'|\/\*[^]*?(?:\*\/|$)/g;
  const unquoted = sourceText.replace(tokens, (_all, double, single) => {
    const text = double ?? single;
    if (text !== undefined) add(text.replace(/\\(?:\r\n|\n)/g, ''));
    return ' ';
  });
  for (const match of unquoted.matchAll(/url\(([^)]*)\)/gi)) add(match[1]);
  return [...specifiers];
}

function extractModuleReferences(rootDir, filePath) {
  const relFile = relative(rootDir, filePath).replaceAll('\\', '/');
  const sourceText = readFileSync(filePath, 'utf8');
  if (STYLE_EXT_RE.test(filePath)) {
    return { specifiers: extractStyleReferences(sourceText), pathLiterals: [], problems: [] };
  }
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath),
  );
  const specifiers = [];
  const pathLiterals = [];
  const problems = [];

  for (const ref of sf.referencedFiles) {
    specifiers.push(
      ref.fileName.startsWith('.') || isAbsolute(ref.fileName) ? ref.fileName : `./${ref.fileName}`,
    );
  }
  for (const ref of sf.typeReferenceDirectives) {
    specifiers.push(ref.fileName);
  }

  const visit = (node) => {
    // Any text that is a relative path, so `new Worker(new URL('../..'))` and `vi.importActual`
    // are caught too.
    if (isStringLiteralNode(node) && /^\.\.?\//.test(node.text)) pathLiterals.push(node.text);
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportSpecifier(node) || ts.isBindingElement(node)) {
      const importedName = (node.propertyName ?? node.name).text; // undefined for a pattern
      if (importedName === 'createRequire') {
        problems.push(`${relFile}: forbidden createRequire import in dock (Rule 2)`);
      }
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
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && isStringLiteralNode(node.argument.literal)) {
        specifiers.push(node.argument.literal.text);
      } else {
        problems.push(`${relFile}: forbidden non-literal import() type (Rule 2)`);
      }
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (staticMemberName(node) === 'createRequire') {
        problems.push(`${relFile}: forbidden createRequire access in dock (Rule 2)`);
      }
    } else if (ts.isCallExpression(node)) {
      const expr = unwrapExpr(node.expression);
      const isDynamicImport = expr.kind === ts.SyntaxKind.ImportKeyword;
      const isBareRequire = ts.isIdentifier(expr) && expr.text === 'require';
      const isMemberExpr =
        ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr);
      const memberName = isMemberExpr ? staticMemberName(expr) : null;
      const memberTarget = isMemberExpr ? unwrapExpr(expr.expression) : null;
      const isMemberRequire = memberName === 'require';
      const isRequireResolve =
        memberName === 'resolve' &&
        memberTarget !== null &&
        ts.isIdentifier(memberTarget) &&
        memberTarget.text === 'require';
      const isCreateRequire =
        (ts.isIdentifier(expr) && expr.text === 'createRequire') || memberName === 'createRequire';
      const isImportMetaGlob =
        (memberName === 'glob' || memberName === 'globEager') &&
        memberTarget !== null &&
        isImportMetaNode(memberTarget);

      if (isCreateRequire) {
        problems.push(`${relFile}: forbidden createRequire() call in dock (Rule 2)`);
      } else if (isImportMetaGlob) {
        problems.push(`${relFile}: forbidden import.meta.${memberName}() call in dock (Rule 2)`);
      } else if (isDynamicImport || isBareRequire || isMemberRequire || isRequireResolve) {
        const arg0 = unwrapExpr(node.arguments[0]);
        if (isStringLiteralNode(arg0)) {
          specifiers.push(arg0.text);
        } else {
          problems.push(`${relFile}: forbidden non-literal dynamic import/require (Rule 2)`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return { specifiers: [...new Set(specifiers)], pathLiterals, problems };
}

function isForbiddenDockPackage(specifier) {
  if (specifier === '@flicker/dock-sdk' || specifier.startsWith('@flicker/dock-sdk/')) {
    return false;
  }
  return specifier.startsWith('@flicker/dock-');
}

function escapesDir(baseDir, resolvedTarget) {
  return !isInsideDir(resolve(baseDir), resolve(resolvedTarget));
}

function resolveLocalFileSpec(baseDir, spec) {
  if (spec.startsWith('file://')) {
    try {
      return fileURLToPath(spec);
    } catch {
      return null;
    }
  }
  return resolve(baseDir, spec);
}

/** `dockId` is null for a shared package, which may not import any dock. */
function checkCrossDockImport(rootDir, docksDir, ownDir, dockId, filePath, specifier) {
  const relFile = relative(rootDir, filePath).replaceAll('\\', '/');
  if (isForbiddenDockPackage(specifier)) {
    return `${relFile}: forbidden cross-dock import "${specifier}" (Rule 2)`;
  }
  let resolved = null;
  if (specifier.startsWith('.') || isAbsolute(specifier) || specifier.startsWith('file://')) {
    resolved = specifier.startsWith('file://')
      ? resolveLocalFileSpec(dirname(filePath), specifier)
      : isAbsolute(specifier)
        ? resolve(specifier)
        : resolve(dirname(filePath), specifier);
    if (resolved !== null) {
      const relToDocks = relative(docksDir, resolved).replaceAll('\\', '/');
      if (relToDocks && !relToDocks.startsWith('..') && !isAbsolute(relToDocks)) {
        const targetDock = relToDocks.split('/')[0];
        if (targetDock && targetDock !== dockId) {
          return `${relFile}: forbidden cross-dock path into dock "${targetDock}" via "${specifier}" (Rule 2)`;
        }
      }
    }
  }
  const match = /(?:^|\/)docks\/([a-z0-9-]+)(?:\/|$)/.exec(specifier);
  if (match && match[1] !== dockId) {
    return `${relFile}: forbidden cross-dock import "${specifier}" (Rule 2)`;
  }
  // A file elsewhere could pass another dock on, so nothing outside the folder is allowed.
  if (resolved !== null && escapesDir(ownDir, resolved)) {
    return `${relFile}: forbidden path "${specifier}" leaving ${relative(rootDir, ownDir).replaceAll('\\', '/')} (Rule 2)`;
  }
  return null;
}

function collectImportMapTargets(value, out) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectImportMapTargets(item, out);
  } else if (isPlainObject(value)) {
    for (const nested of Object.values(value)) collectImportMapTargets(nested, out);
  }
}

function checkPackageJson(rootDir, dockDir, dockId, pkgPath, unshared, problems) {
  const relPkg = relative(rootDir, pkgPath).replaceAll('\\', '/');
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch {
    problems.push(`${relPkg}: invalid JSON`);
    return;
  }
  if (!isPlainObject(pkg)) {
    problems.push(`${relPkg}: package.json must contain a JSON object`);
    return;
  }

  if (dockId !== null && pkg.name !== `@flicker/dock-${dockId}`) {
    problems.push(`${relPkg}: name must be "@flicker/dock-${dockId}"`);
  }

  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const deps = pkg[section];
    if (!isPlainObject(deps)) continue;
    for (const [depName, depSpec] of Object.entries(deps)) {
      if (isForbiddenDockPackage(depName)) {
        problems.push(`${relPkg}: forbidden dock dependency "${depName}" in ${section} (Rule 2)`);
      }
      if (unshared.has(depName)) {
        problems.push(
          `${relPkg}: forbidden dependency "${depName}" in ${section}: apps and tools may load docks (Rule 2)`,
        );
      }
      if (typeof depSpec === 'string') {
        const trimmedSpec = depSpec.trim();
        const aliasMatch = /^(?:npm|workspace):(@[^@\s/]+\/[^@\s/]+|[^@\s/]+)/.exec(trimmedSpec);
        if (aliasMatch && aliasMatch[1] && isForbiddenDockPackage(aliasMatch[1])) {
          problems.push(
            `${relPkg}: forbidden dock dependency alias "${depSpec}" in ${section} (Rule 2)`,
          );
        }
        const localMatch = /^(?:file|link|portal):(.+)$/.exec(trimmedSpec);
        if (localMatch && localMatch[1]) {
          const target = trimmedSpec.startsWith('file://')
            ? resolveLocalFileSpec(dockDir, trimmedSpec)
            : resolve(dockDir, localMatch[1]);
          if (target === null || escapesDir(dockDir, target)) {
            problems.push(
              `${relPkg}: forbidden dependency path "${depSpec}" escaping dock dir in ${section} (Rule 2)`,
            );
          }
        } else if (
          trimmedSpec !== 'workspace:*' &&
          !VERSION_RE.test(trimmedSpec) &&
          !(aliasMatch && trimmedSpec.startsWith('npm:'))
        ) {
          problems.push(
            `${relPkg}: dependency "${depName}" in ${section} must be "workspace:*" or a version, not "${depSpec}" (Rule 2)`,
          );
        }
      }
    }
  }

  if (isPlainObject(pkg.imports)) {
    const targets = [];
    collectImportMapTargets(pkg.imports, targets);
    for (const target of targets) {
      if (isForbiddenDockPackage(target)) {
        problems.push(`${relPkg}: forbidden dock target "${target}" in imports (Rule 2)`);
        continue;
      }
      const match = /(?:^|\/)docks\/([a-z0-9-]+)(?:\/|$)/.exec(target);
      if (match && match[1] !== dockId) {
        problems.push(`${relPkg}: forbidden cross-dock target "${target}" in imports (Rule 2)`);
        continue;
      }
      if (target.startsWith('.') || isAbsolute(target) || target.startsWith('file:')) {
        const resolved = target.startsWith('file://')
          ? resolveLocalFileSpec(dockDir, target)
          : target.startsWith('file:')
            ? resolve(dockDir, target.slice('file:'.length))
            : isAbsolute(target)
              ? resolve(target)
              : resolve(dockDir, target);
        if (resolved === null || escapesDir(dockDir, resolved)) {
          problems.push(`${relPkg}: forbidden imports path "${target}" escaping dock dir (Rule 2)`);
        }
      }
    }
  }
}

function checkTsconfigs(rootDir, dockDir, problems) {
  for (const name of readdirSync(dockDir).sort(byCodeUnit)) {
    if (!TSCONFIG_NAME_RE.test(name)) continue;
    const cfgPath = join(dockDir, name);
    const relCfg = relative(rootDir, cfgPath).replaceAll('\\', '/');
    const stat = lstatOrNull(cfgPath);
    if (stat === null || stat.isSymbolicLink() || !stat.isFile()) {
      problems.push(`${relCfg}: tsconfig must be a regular file (not a symlink)`);
      continue;
    }
    const read = ts.readConfigFile(cfgPath, ts.sys.readFile);
    if (read.error || !isPlainObject(read.config)) {
      problems.push(`${relCfg}: invalid tsconfig JSON`);
      continue;
    }
    const cfg = read.config;
    const cfgDir = dirname(cfgPath);
    let baseDir = cfgDir;
    if (isPlainObject(cfg.compilerOptions)) {
      const { baseUrl, paths } = cfg.compilerOptions;
      if (typeof baseUrl === 'string') {
        const resolvedBase = resolve(cfgDir, baseUrl);
        if (escapesDir(dockDir, resolvedBase)) {
          problems.push(
            `${relCfg}: compilerOptions.baseUrl "${baseUrl}" escapes dock dir (Rule 2)`,
          );
        } else {
          baseDir = resolvedBase;
        }
      }
      if (isPlainObject(paths)) {
        for (const [alias, targets] of Object.entries(paths)) {
          if (!isStringArray(targets)) continue;
          for (const target of targets) {
            if (isForbiddenDockPackage(target)) {
              problems.push(
                `${relCfg}: compilerOptions.paths["${alias}"] targets forbidden dock "${target}" (Rule 2)`,
              );
            } else if (escapesDir(dockDir, resolve(baseDir, target))) {
              problems.push(
                `${relCfg}: compilerOptions.paths["${alias}"] target "${target}" escapes dock dir (Rule 2)`,
              );
            }
          }
        }
      }
    }
    for (const field of ['include', 'files']) {
      if (Array.isArray(cfg[field])) {
        for (const entry of cfg[field]) {
          if (typeof entry === 'string' && escapesDir(dockDir, resolve(cfgDir, entry))) {
            problems.push(`${relCfg}: ${field} entry "${entry}" escapes dock dir (Rule 2)`);
          }
        }
      }
    }
    const extendsList =
      typeof cfg.extends === 'string'
        ? [cfg.extends]
        : Array.isArray(cfg.extends)
          ? cfg.extends
          : [];
    for (const ext of extendsList) {
      if (typeof ext !== 'string') continue;
      if (ext.startsWith('.') || isAbsolute(ext)) {
        if (escapesDir(dockDir, resolve(cfgDir, ext))) {
          problems.push(`${relCfg}: extends "${ext}" escapes dock dir (Rule 2)`);
        }
      } else if (isForbiddenDockPackage(ext)) {
        problems.push(`${relCfg}: extends targets forbidden dock "${ext}" (Rule 2)`);
      }
    }
    if (Array.isArray(cfg.references)) {
      for (const ref of cfg.references) {
        if (isPlainObject(ref) && typeof ref.path === 'string') {
          if (escapesDir(dockDir, resolve(cfgDir, ref.path))) {
            problems.push(`${relCfg}: reference "${ref.path}" escapes dock dir (Rule 2)`);
          }
        }
      }
    }
  }
}

function recordBaseDataMigrations(rootDir, migrationNumbers) {
  const baseDataDir = join(rootDir, 'packages', 'db', 'migrations', 'data');
  const baseStat = lstatOrNull(baseDataDir);
  if (baseStat === null || !baseStat.isDirectory()) return;
  for (const file of readdirSync(baseDataDir).sort(byCodeUnit)) {
    if (file === '.gitkeep') continue;
    const match = MIGRATION_NAME_RE.exec(file);
    if (match) {
      migrationNumbers.set(match[1], `packages/db/migrations/data/${file}`);
    }
  }
}

function tablePrefix(dockId) {
  return `dk_${dockId.replace(/-/g, '_')}_`;
}

/** The only statements a dock migration may hold. `OWN` stands for a table or function of the dock. */
const DOCK_STATEMENTS = [
  '^create table (?:if not exists )?OWN \\(',
  '^alter table (?:if exists )?(?:only )?OWN ',
  '^create (?:unique )?index (?:if not exists )?(?:[a-z0-9_]+ )?on (?:only )?OWN ',
  '^update (?:only )?OWN set ',
  '^(?:grant|revoke) (?:(?!on )[a-z0-9_(),]+ )+on (?:table )?OWN (?:, OWN )*(?:to|from) ',
  '^(?:grant|revoke) execute on function OWN \\([^)]*\\) (?:to|from) ',
  "^select app \\. protect \\( 'OWN' \\)$",
  "^select app \\. keep_to_outlet \\( 'OWN' \\)$",
  "^select app \\. forget_with_customer \\( 'OWN' , '[a-z0-9_]+' \\)$",
  '^create (?:or replace )?function OWN \\(',
  '^create (?:or replace )?trigger [a-z0-9_]+ (?:(?!on )[a-z0-9_,]+ )+on OWN ',
];

/** They change the database itself. A function doing so later would get past the list above. */
const STRUCTURE_COMMANDS = new Set(['grant', 'revoke', 'alter', 'drop', 'create']);

/**
 * Splits SQL into statements without comments, in lower case, one space between tokens. `words` are
 * the commands and names in it, also those in a function's body, but no text such as an error message.
 */
function sqlStatements(sql) {
  const statements = [{ parts: [], words: [] }];
  for (const { kind, text } of sqlTokens(sql)) {
    if (kind === 'symbol' && text === ';') {
      statements.push({ parts: [], words: [] });
      continue;
    }
    const { parts, words } = statements.at(-1);
    const plain = /^"([a-z_][a-z0-9_]*)"$/.exec(text)?.[1];
    parts.push(plain ?? (kind === 'string' ? plainSql(text) : text));
    if (kind === 'word') words.push(text);
    if (kind === 'string' && text.startsWith('$')) {
      for (const token of sqlTokens(dollarBody(text))) {
        if (token.kind === 'word') words.push(token.text);
      }
    }
  }
  return statements
    .filter((s) => s.parts.length > 0)
    .map((s) => ({ statement: s.parts.join(' ').toLowerCase(), words: s.words }));
}

/**
 * A dock's SQL may name only its own `dk_<id>_*` tables, and may only do what is on the list above.
 * With docks `table` and `table-map`, `dk_table_map_x` belongs to `table-map`.
 */
function checkDockSql(label, dockId, dockIds, sql, problems) {
  const own = tablePrefix(dockId);
  const longer = dockIds.map(tablePrefix).filter((p) => p !== own && p.startsWith(own));
  const allowed = DOCK_STATEMENTS.map(
    (pattern) => new RegExp(pattern.replaceAll('OWN', `(?:public \\. )?${own}[a-z0-9_]+`)),
  );
  const foreign = new Set();
  for (const { statement, words } of sqlStatements(sql)) {
    for (const [name] of statement.matchAll(/(?<![a-z0-9$])dk_[a-z0-9_]*/g)) {
      if (!name.startsWith(own) || longer.some((p) => name.startsWith(p))) foreign.add(name);
    }
    const start = statement.split(' ').slice(0, 6).join(' ');
    if (!allowed.some((pattern) => pattern.test(statement))) {
      problems.push(`${label}: "${start}" is not something a dock migration may do (Rule 2)`);
    } else if (/(?:^| )u & ['"]/.test(statement)) {
      problems.push(`${label}: "${start}" has escaped text the lint cannot read (Rule 2)`);
    } else if (/^create (?:or replace )?function /.test(statement)) {
      // Such a function could run a hidden statement, or run with the owner's rights.
      if (/\bexecute\b|\bsecurity definer\b/.test(statement)) {
        problems.push(`${label}: "${start}" uses EXECUTE or SECURITY DEFINER (Rule 2)`);
      } else if (/ as e?'/.test(statement)) {
        // In plain quotes a word can be split or escaped, so that it is not seen below.
        problems.push(`${label}: "${start}" must have its body between $$ (Rule 2)`);
      }
      const command = words.slice(1).find((word) => STRUCTURE_COMMANDS.has(word));
      if (command !== undefined) {
        problems.push(`${label}: "${start}" uses ${command.toUpperCase()} inside (Rule 2)`);
      }
    }
  }
  for (const name of foreign) {
    problems.push(`${label}: names "${name}", which is not this dock's table (Rule 2)`);
  }
}

function dollarBody(text) {
  const tag = text.slice(0, text.indexOf('$', 1) + 1);
  return text.slice(tag.length, text.endsWith(tag) ? -tag.length : undefined);
}

/** Text in quotes as it is; a `$$` body without its marks and comments. */
function plainSql(text) {
  if (!text.startsWith('$')) return text;
  return sqlTokens(dollarBody(text))
    .map((t) => (t.kind === 'string' ? plainSql(t.text) : t.text))
    .join(' ');
}

/** Names of workspace packages that may load docks, so neither docks nor packages may use them. */
function unsharedPackageNames(rootDir) {
  const names = new Set();
  for (const group of ['apps', 'tools']) {
    const groupDir = join(rootDir, group);
    if (lstatOrNull(groupDir) === null) continue;
    for (const entry of readdirSync(groupDir)) {
      const pkgPath = join(groupDir, entry, 'package.json');
      if (lstatOrNull(pkgPath) === null) continue;
      const { name } = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (typeof name === 'string') names.add(name);
    }
  }
  return names;
}

/** A shared package that imports a dock would hand it to every other dock. */
function lintSharedPackages(rootDir, docksDir, unshared, problems) {
  const packagesDir = join(rootDir, 'packages');
  if (lstatOrNull(packagesDir) === null) return;
  for (const name of readdirSync(packagesDir).sort(byCodeUnit)) {
    const dir = join(packagesDir, name);
    const pkgPath = join(dir, 'package.json');
    if (lstatOrNull(pkgPath) === null) continue;
    checkPackageJson(rootDir, dir, null, pkgPath, unshared, problems);
    checkTsconfigs(rootDir, dir, problems);
    for (const filePath of walkFiles(rootDir, dir, realpathSync(dir), dir, problems)) {
      for (const specifier of extractModuleReferences(rootDir, filePath).specifiers) {
        const problem = checkCrossDockImport(rootDir, docksDir, dir, null, filePath, specifier);
        if (problem) problems.push(problem);
      }
    }
  }
}

/** Lints all docks under `<rootDir>/docks` for manifest rules, migrations, and cross-dock imports. */
export function lintDocks(rootDir = REPO_ROOT) {
  const docksDir = join(rootDir, 'docks');
  const problems = [];
  const docks = [];
  const unshared = unsharedPackageNames(rootDir);
  lintSharedPackages(rootDir, docksDir, unshared, problems);

  const docksStat = lstatOrNull(docksDir);
  if (docksStat === null) return { problems, docks };
  if (docksStat.isSymbolicLink() || !docksStat.isDirectory()) {
    problems.push('docks: directory must not be a symlink');
    return { problems, docks };
  }

  const entries = readdirSync(docksDir).sort(byCodeUnit);
  const seenNumbers = new Map();
  const seenCapabilities = new Map();
  const migrationNumbers = new Map();
  recordBaseDataMigrations(rootDir, migrationNumbers);

  for (const dockId of entries) {
    if (dockId.startsWith('.') || dockId === '__fixtures__') continue;
    const dockDir = join(docksDir, dockId);
    const dockStat = lstatOrNull(dockDir);
    if (dockStat === null) continue;
    if (dockStat.isSymbolicLink()) {
      problems.push(`docks/${dockId}: dock directory must not be a symlink`);
      continue;
    }
    if (!dockStat.isDirectory()) continue;
    const realDockDir = realpathSync(dockDir);

    if (RESERVED_DOCK_IDS.has(dockId)) {
      problems.push(`docks/${dockId}: folder name "${dockId}" is reserved`);
    }

    const pkgPath = join(dockDir, 'package.json');
    const pkgStat = lstatOrNull(pkgPath);
    if (pkgStat === null) {
      problems.push(`docks/${dockId}: missing package.json`);
    } else if (pkgStat.isSymbolicLink() || !pkgStat.isFile()) {
      problems.push(`docks/${dockId}/package.json: must be a regular file (not a symlink)`);
    } else {
      checkPackageJson(rootDir, dockDir, dockId, pkgPath, unshared, problems);
    }

    checkTsconfigs(rootDir, dockDir, problems);

    const manifestPath = join(dockDir, 'manifest.ts');
    const manifestStat = lstatOrNull(manifestPath);
    if (manifestStat === null) {
      problems.push(`docks/${dockId}: missing manifest.ts`);
    } else if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      problems.push(`docks/${dockId}/manifest.ts: must be a regular file (not a symlink)`);
    } else {
      const parsed = extractManifestObject(manifestPath);
      if (parsed.error) {
        problems.push(`docks/${dockId}/manifest.ts: ${parsed.error}`);
      } else {
        const manifestProblems = validateManifest(dockId, parsed.manifest);
        problems.push(...manifestProblems);
        const { number, name, capabilities } = parsed.manifest;
        if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 1) {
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
        docks.push({
          id: dockId,
          name: typeof name === 'string' ? name : dockId,
          tables: isStringArray(parsed.manifest.tables) ? parsed.manifest.tables : [],
        });
      }
    }

    const dbDir = join(dockDir, 'db');
    const dbStat = lstatOrNull(dbDir);
    if (dbStat !== null) {
      if (dbStat.isSymbolicLink()) {
        problems.push(`docks/${dockId}/db: directory must not be a symlink`);
      } else if (dbStat.isDirectory()) {
        const migDir = join(dbDir, 'migrations');
        const migStat = lstatOrNull(migDir);
        if (migStat !== null) {
          if (migStat.isSymbolicLink() || !migStat.isDirectory()) {
            problems.push(`docks/${dockId}/db/migrations: must be a regular directory`);
          } else if (!isInsideDir(realDockDir, realpathSync(migDir))) {
            problems.push(`docks/${dockId}/db/migrations: escapes dock directory`);
          } else {
            const realMigDir = realpathSync(migDir);
            for (const file of readdirSync(migDir).sort(byCodeUnit)) {
              if (file === '.gitkeep') continue;
              const migFile = join(migDir, file);
              const migFileStat = lstatOrNull(migFile);
              if (
                migFileStat === null ||
                migFileStat.isSymbolicLink() ||
                !migFileStat.isFile() ||
                !isInsideDir(realMigDir, realpathSync(migFile))
              ) {
                problems.push(`docks/${dockId}/db/migrations/${file}: must be a regular file`);
                continue;
              }
              checkDockSql(
                `docks/${dockId}/db/migrations/${file}`,
                dockId,
                entries.filter((entry) => DOCK_ID_RE.test(entry)),
                readFileSync(migFile, 'utf8'),
                problems,
              );
              const match = MIGRATION_NAME_RE.exec(file);
              if (!match) {
                problems.push(`docks/${dockId}/db/migrations/${file}: invalid migration name`);
                continue;
              }
              const existing = migrationNumbers.get(match[1]);
              if (existing) {
                problems.push(
                  `docks/${dockId}/db/migrations/${file}: duplicate migration number ${match[1]} (conflicts with ${existing})`,
                );
              } else {
                migrationNumbers.set(match[1], `docks/${dockId}/db/migrations/${file}`);
              }
            }
          }
        }
      }
    }

    for (const filePath of walkFiles(rootDir, dockDir, realDockDir, dockDir, problems)) {
      const refs = extractModuleReferences(rootDir, filePath);
      problems.push(...refs.problems);
      for (const specifier of new Set([...refs.specifiers, ...refs.pathLiterals])) {
        const problem = checkCrossDockImport(
          rootDir,
          docksDir,
          dockDir,
          dockId,
          filePath,
          specifier,
        );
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
