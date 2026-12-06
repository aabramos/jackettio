import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));

const {createTorrentItem} = await import('../src/lib/jackett.js');
const languages = (name) => createTorrentItem({name, guid: name, indexerId: 'x'}).languages.map(lang => lang.value).sort();

test('Portuguese audio: Portugal and Brazil are told apart', () => {
  assert.deepEqual(languages('Show S01E01 1080p PT-PT WEB-DL'), ['portuguese']);
  assert.deepEqual(languages('Show S01E01 1080p Português WEB-DL'), ['portuguese']);
  assert.deepEqual(languages('Filme 2024 1080p Dublado PT-BR'), ['brazilian']);
  assert.deepEqual(languages('Filme.2024.1080p.WEB-DL.DUAL.5.1'), ['multi']);
  assert.deepEqual(languages('Movie 2024 1080p Dual Audio ENG'), ['english', 'multi']);
  assert.deepEqual(languages('Movie 2024 MULTi 1080p'), ['multi']);
  // First and last words are detected too
  assert.deepEqual(languages('Portuguese Movie Night'), ['portuguese']);
  assert.deepEqual(languages('Movie 2024 1080p ENG'), ['english']);
});

test('no false positives on common words', () => {
  assert.deepEqual(languages('Sombras de Cobre 2024 1080p'), []);
  assert.deepEqual(languages('Show S01E01 1080p WEB-DL x264'), []);
});
