import assert from 'node:assert/strict';
import test from 'node:test';
import {fitnessItems, fitnessProgress} from './fitnessScore.ts';
import {present} from './presentation.ts';

function report(base = 80, bonus = 0) {
  return {
    score: base + bonus * 2, grade:'合成等级', eye:null,
    ...Object.fromEntries(fitnessItems.map(item => [item.key, {
      base_score:base, bonus_score:item.bonusEligible ? bonus : 0,
      score:base + (item.bonusEligible ? bonus : 0), grade:'合成项目', rank:'合成等级', color:'Green',
    }]))
  };
}

test('all seven national weights and colored lengths follow the real weighted points', () => {
  assert.equal(fitnessItems.reduce((sum, item) => sum + item.weight, 0), 100);
  const data=fitnessProgress(report());
  assert.deepEqual(data.segments.map(item => [item.key, item.weight, item.weightedScore]), [
    ['bmi',15,12], ['vc',15,12], ['short_run',20,16], ['sit_and_reach',10,8],
    ['jump',10,8], ['pull_and_sit',10,8], ['run',20,16],
  ]);
  assert.equal(data.total,80);
  assert.equal(data.max,100);
  assert.equal(data.complete,true);
});

test('additional points are separate from the weight and can increase the total above 100', () => {
  const data=fitnessProgress(report(100,10));
  assert.equal(data.total,120);
  assert.equal(data.max,120);
  const run=data.segments.find(item=>item.key==='run');
  assert.equal(run.weightedScore,20);
  assert.equal(run.bonus,10);
  assert.equal(run.contribution,30);
});

test('missing detail, zero and unseparated legacy additional points stay distinguishable', () => {
  const raw=report();
  raw.bmi.base_score=0;
  raw.vc.base_score=null;
  raw.run.base_score=null;
  raw.run.bonus_score=null;
  delete raw.pull_and_sit.base_score;
  delete raw.pull_and_sit.bonus_score;
  const data=fitnessProgress(raw);
  assert.equal(data.complete,false);
  assert.equal(data.segments.find(item=>item.key==='bmi').weightedScore,0);
  for (const key of ['vc','run','pull_and_sit']) assert.equal(data.segments.find(item=>item.key===key).weightedScore,null);
  assert.equal(data.total,32);
});

test('presentation keeps original table scores while hiding internal fields from the details',()=>{
  const data=present('gym_grade',report(100,10));
  assert.equal(data.summary.score,120);
  assert.equal(data.fitnessProgress.total,120);
  assert.equal(data.rows.length,7);
  assert.deepEqual(Object.keys(data.rows[0]).sort(),['grade','item','rank','score']);
  assert.equal(data.rows.find(row=>row.item==='耐力跑').score,110);
});
