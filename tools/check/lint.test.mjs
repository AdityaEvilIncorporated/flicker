import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const lint = async (work) => {
  const code = `import type { Tx } from '@flicker/db';
import { menuCalls } from '@flicker/schemas';
import type { CallDock } from '@flicker/station/events';
export async function save(tx: Tx, callDock: CallDock): Promise<void> {
  ${work}
}
`;
  // Typed linting needs the path of a file that a tsconfig.json covers. Its content is not read.
  const [result] = await new ESLint().lintText(code, {
    filePath: 'packages/dock-sdk/src/calls.ts',
  });
  return result.messages.map((m) => m.ruleId ?? m.message);
};

test.each([
  "tx.execute('SELECT 1');",
  "tx.transaction(async (inner) => inner.execute('SELECT 1'));",
  "callDock('menu', menuCalls).readMenu({ channel: 'dine_in' });",
])('nobody waits for %s', { timeout: 60_000 }, async (work) => {
  const used = `await tx.execute('SELECT 1'); await callDock('menu', menuCalls).readMenu({ channel: 'dine_in' });`;
  expect(await lint(used)).toEqual([]);
  expect(await lint(`${used} ${work}`)).toEqual(['@typescript-eslint/no-floating-promises']);
});
