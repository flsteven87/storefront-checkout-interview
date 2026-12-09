import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv } from '../src/csv.js';

const productsCsv = readFileSync(new URL('../../../data/products.csv', import.meta.url), 'utf8');

test('a quoted field may span lines and hold doubled quotes', () => {
  const records = parseCsv('a,b\n1,"x\n""y"""\n2,z\n');
  assert.deepEqual(records, [
    { line: 1, fields: ['a', 'b'] },
    { line: 2, fields: ['1', 'x\n"y"'] },
    { line: 4, fields: ['2', 'z'] },
  ]);
});

test('products.csv has 49 data records and GIFTBOX-SAMPLER keeps its multi-line description', () => {
  const [header, ...rows] = parseCsv(productsCsv);
  assert.equal(header.line, 1);
  assert.equal(rows.length, 49);
  const giftbox = rows.find((r) => r.fields[0] === 'GIFTBOX-SAMPLER');
  assert.equal(giftbox.line, 31);
  assert.equal(giftbox.fields[2], 'Includes:\n- 1 enamel mug\n- 1 cedar candle\n"Perfect" for first-time campers');
  assert.equal(giftbox.fields[4], '5600');
  assert.equal(giftbox.fields[6], '14');
  const afterIt = rows.find((r) => r.fields[0] === 'PIN-ENAMEL-CAMP');
  assert.equal(afterIt.line, 35);
});
