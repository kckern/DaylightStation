// @vitest-environment node
// The config's environment split (2026-11-29): JSX specs get the happy-dom
// environment, every other spec runs in plain Node, and a Node spec opts into a
// DOM by NAME (`daylight-dom`), which the alias resolves to the same file.
import { test, expect } from 'vitest';
import path from 'node:path';
import config from '../../_infrastructure/config/vitest.config.mjs';

const DOM_ENV = path.resolve(config.root, 'tests/_infrastructure/frontend-env.mjs');
const project = (name) => config.test.projects.find((p) => p.test.name === name)?.test;

test('JSX specs run in the happy-dom environment', () => {
  expect(project('dom')).toMatchObject({ environment: DOM_ENV, include: ['**/*.{test,spec}.?(c|m)[jt]sx'] });
});

test('every other spec runs in plain Node', () => {
  expect(project('node')).toMatchObject({ environment: 'node', include: ['**/*.{test,spec}.?(c|m)[jt]s'] });
});

test('the opt-in name resolves to the same DOM environment the JSX project uses', () => {
  expect(config.resolve.alias['vitest-environment-daylight-dom']).toBe(DOM_ENV);
});

test('this spec itself runs without a DOM', () => {
  expect(typeof document).toBe('undefined');
});
