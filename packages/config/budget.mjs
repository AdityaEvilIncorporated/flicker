import { gzipSync } from 'node:zlib';

/**
 * Fails the build when the files needed to show the first screen grow past `limitKb`, compressed.
 * That is the entry script, everything it imports directly, and their styles. Screens fetched
 * later and fonts do not count.
 * @param {number} limitKb
 */
export function firstLoadLimit(limitKb) {
  return {
    name: 'flicker-first-load-limit',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const names = new Set();
      const add = (name) => {
        const chunk = bundle[name];
        if (names.has(name) || !chunk) return;
        names.add(name);
        chunk.viteMetadata?.importedCss.forEach((css) => names.add(css));
        chunk.imports?.forEach(add);
      };
      Object.values(bundle)
        .filter((file) => file.type === 'chunk' && file.isEntry)
        .forEach((file) => add(file.fileName));

      let bytes = 0;
      for (const name of names) {
        const file = bundle[name];
        bytes += gzipSync(file.type === 'chunk' ? file.code : file.source).length;
      }
      const kb = bytes / 1000;
      if (kb > limitKb) {
        this.error(`First load is ${kb.toFixed(1)} kB compressed, over the ${limitKb} kB limit.`);
      }
      if (process.env.FIRST_LOAD) process.stdout.write(`First load ${kb.toFixed(1)} kB\n`);
    },
  };
}
