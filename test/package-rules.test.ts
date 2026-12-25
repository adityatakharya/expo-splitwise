import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = new URL('../src/', import.meta.url);
const files = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts'));
const textOf = (name: string) => readFileSync(new URL(name, source), 'utf8');

test('only the Expo entry imports Expo', () => {
  for (const name of files) {
    const imports = [...textOf(name).matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
    const outside = imports.filter((path) => !path.startsWith('.'));
    if (name !== 'expo/index.ts') assert.deepEqual(outside, [], name);
  }
});

test('nothing React Native lacks is used by the phone parts', () => {
  for (const name of files) {
    const code = textOf(name);
    assert.ok(!/AbortSignal\.(timeout|any)/.test(code), name);
    if (!name.startsWith('server/')) assert.ok(!code.includes('crypto.subtle'), name);
  }
});
