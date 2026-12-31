import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseSectionIds,moveSection,buildTiming} from './plan.ts';

test('preserves exact identifiers, distinct suffixes and first entry order',()=>{
  assert.deepEqual(parseSectionIds(' TB001WY24Ⅱ-01，TB001WY24Ⅱ-02\nTB001WY24Ⅱ-01；A2001019M-2,A123-003 '),
    ['TB001WY24Ⅱ-01','TB001WY24Ⅱ-02','A2001019M-2','A123-003']);
  assert.deepEqual(parseSectionIds(' \n,；'), []);
  assert.deepEqual(parseSectionIds('A-01 a-01 A-1'), ['A-01','a-01','A-1']);
});

test('rejects codes without a specific section and invalid characters',()=>{
  for (const text of ['TB001WY24Ⅱ','TB001WY24Ⅱ-','TB001WY24Ⅱ-Ｑ','A-0<script>','课程01']) {
    assert.throws(()=>parseSectionIds(text), /数字后缀/);
  }
  assert.throws(()=>parseSectionIds('A-01 A-no'), /数字后缀/);
});

test('moves priorities in both directions without changing the prior snapshot',()=>{
  const ids = ['A-01','B-02','C-03'];
  assert.deepEqual(moveSection(ids,0,2), ['B-02','C-03','A-01']);
  assert.deepEqual(moveSection(ids,2,0), ['C-03','A-01','B-02']);
  assert.deepEqual(moveSection(ids,-1,2), ids);
  assert.deepEqual(moveSection(ids,1,1.5), ids);
  assert.deepEqual(ids, ['A-01','B-02','C-03']);
});

test('validates just one future local opening time',()=>{
  const start = new Date(2028,1,29,18,0,1).getTime();
  assert.deepEqual(buildTiming('2028-02-29T18:00:01',start-1), {start});
  assert.throws(()=>buildTiming('2028-02-29T18:00:01',start),/晚于当前/);
  for (const date of ['2027-02-29T18:00','2028-04-31T18:00','2028-02-29T24:00','2028-02-29T18:60',
    '2028-02-29T18:00Z','2028-00-29T18:00','2028-2-29T18:00']) {
    assert.throws(()=>buildTiming(date,start-1), /有效/);
  }
});
