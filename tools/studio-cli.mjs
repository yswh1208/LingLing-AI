#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, compose, listEntries } from '../src/studio/role-library.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [action, role, ...rest] = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const at = rest.indexOf(`--${name}`);
  return at >= 0 ? rest[at + 1] : fallback;
};
if (!['lingling', 'feiyu', 'xiayizhou'].includes(role)) {
  console.error('用法：node tools/studio-cli.mjs list <role> <category> | compose <role> --characters X --outfits Y --scene Z');
  process.exit(2);
}
if (action === 'list') {
  const category = rest[0] || 'characters';
  if (!CATEGORIES.includes(category)) {
    console.error('未知分类：' + category);
    process.exit(2);
  }
  console.log(JSON.stringify(listEntries(ROOT, role, category).map((entry) => ({
    id: entry.id, name: entry.name, images: entry.images.length, description: entry.description.slice(0, 80),
  })), null, 2));
} else if (action === 'compose') {
  const result = compose(ROOT, role, {
    characters: arg('characters') ? arg('characters').split(',') : [],
    outfits: arg('outfits') ? arg('outfits').split(',') : [],
    scene: arg('scene'),
    props: arg('props') ? arg('props').split(',') : [],
    situation: arg('situation'),
    expression: arg('expression'),
    pose: arg('pose'),
    light: arg('light'),
  });
  console.log(JSON.stringify(result, null, 2));
} else {
  console.error('未知动作：' + action);
  process.exit(2);
}
