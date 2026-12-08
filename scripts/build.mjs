import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const dist = path.join(root, 'dist');
const builtinUpdateUrl = (process.env.UPDATE_MANIFEST_URL ?? '').trim();

async function main() {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  await build({
    entryPoints: [path.join(root, 'src/main/main.ts')],
    outfile: path.join(dist, 'main/main.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron'],
    sourcemap: true,
    logLevel: 'info',
    define: {
      __BUILTIN_UPDATE_MANIFEST_URL__: JSON.stringify(builtinUpdateUrl),
    },
  });

  await build({
    entryPoints: [path.join(root, 'src/preload/control.ts')],
    outfile: path.join(dist, 'preload/control.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron'],
    sourcemap: true,
    logLevel: 'info',
  });

  for (const name of ['ball', 'panel']) {
    await build({
      entryPoints: [path.join(root, `src/ui/${name}/${name}.ts`)],
      outfile: path.join(dist, `renderer/${name}/${name}.js`),
      bundle: true,
      platform: 'browser',
      target: ['chrome130'],
      format: 'iife',
      sourcemap: true,
      logLevel: 'info',
    });
    await cp(
      path.join(root, `src/ui/${name}/index.html`),
      path.join(dist, `renderer/${name}/index.html`),
    );
    await cp(
      path.join(root, `src/ui/${name}/${name}.css`),
      path.join(dist, `renderer/${name}/${name}.css`),
    );
  }

  console.log('构建完成: dist/');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
