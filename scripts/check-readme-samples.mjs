// Type-checks every TypeScript sample in the README against the package's sources.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = `${root}node_modules/.cache/readme-samples`;
const samples = [...readFileSync(`${root}README.md`, 'utf8').matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
if (samples.length === 0) throw new Error('No TypeScript samples were found in the README');

rmSync(directory, { recursive: true, force: true });
mkdirSync(directory, { recursive: true });
samples.forEach((sample, index) => writeFileSync(`${directory}/sample-${index + 1}.ts`, sample));
writeFileSync(
  `${directory}/tsconfig.json`,
  JSON.stringify({ extends: '../../../tsconfig.examples.json', compilerOptions: { types: [] }, include: ['./*.ts'] }),
);

const result = spawnSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, '-p', `${directory}/tsconfig.json`], {
  stdio: 'inherit',
});
if (result.status === 0) console.log(`README samples type-check: ${samples.length}`);
process.exit(result.status ?? 1);
