import { chromium } from 'playwright';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';

const exe=process.argv[2]||'src-tauri/target/release/weihuda-desktop.exe';
const server=net.createServer();
await new Promise((ok,fail)=>server.listen(0,'127.0.0.1',ok).once('error',fail));
const port=server.address().port;
await new Promise(ok=>server.close(ok));
const profile=await fs.mkdtemp(path.join(tmpdir(),'weihuda-preview-test-'));
const app=spawn(path.resolve(exe),[],{stdio:'ignore',env:{...process.env,
  WEBVIEW2_USER_DATA_FOLDER:profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}});
let browser;
try {
  for(let i=0;i<60&&!browser;i++){
    await new Promise(ok=>setTimeout(ok,250));
    try {
      const probe = await fetch('http://127.0.0.1:'+port+'/json/version');
      if(probe.ok) browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1000});
    } catch {}
  }
  assert.ok(browser,'WebView2 inspection endpoint did not start');
  const appPage=browser.contexts()[0].pages()[0];
  appPage.setDefaultTimeout(7500);
  const errors=[];
  appPage.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))});
  appPage.on('pageerror',e=>errors.push(e.message.slice(0,200)));
  try {
    await appPage.getByRole('button',{name:'选课助手',exact:true}).click({timeout:8000});

    const work=appPage.getByRole('region',{name:'选课助手工作区'});
    await work.getByText('尚未设置',{exact:true}).waitFor();
    assert.equal(await work.locator('iframe').count(),0);
    const ids=['TB001WY24Ⅱ-576','TB001WY24Ⅱ-534'];
    await work.locator('#enroll-codes').fill(ids.concat(ids[0]).join('\n'));
    await work.getByRole('button',{name:'添加教学班'}).press('Enter');
    const rows=work.locator('.enroll-targets li');
    await rows.nth(1).waitFor();
    assert.equal(await rows.count(),2);
    const firstCourse=work.getByLabel(ids[0]+' 备注内容',{exact:true});
    const editNote=work.getByRole('button',{name:ids[0]+' 备注',exact:true});
    assert.equal(await rows.first().locator('strong').innerText(),ids[0]);
    assert.doesNotMatch(await rows.first().innerText(),/大学英语|学分/);
    assert.equal(await firstCourse.count(),0);
    await editNote.press('Enter');
    await firstCourse.fill('测'.repeat(25)+'多');
    const note='测'.repeat(25);
    assert.equal(await firstCourse.inputValue(),note);
    assert.ok((await firstCourse.boundingBox()).x>(await editNote.boundingBox()).x);
    await firstCourse.press('Escape');
    assert.equal(await firstCourse.count(),0);
    await work.getByRole('button',{name:ids[0]+' 下移',exact:true}).press('Enter');
    assert.equal(await rows.nth(1).locator('strong').innerText(),ids[0]);
    await editNote.press('Enter');
    assert.equal(await firstCourse.inputValue(),note);
    await firstCourse.press('Escape');
    await work.getByRole('button',{name:ids[0]+' 上移',exact:true}).press('Enter');
    console.log('PASS original identifier, inline note, 25-character limit and reorder');
    if(!process.argv.includes('--remarks-only')){
      async function dragToTop() {
        const handle=rows.nth(1).locator('.enroll-grip');
        await handle.scrollIntoViewIfNeeded();
        const from=await handle.boundingBox();
        const to=await rows.first().boundingBox();
        assert.ok(from && to,'drag source and destination must be visible');
        await appPage.mouse.move(from.x+from.width/2,from.y+from.height/2);
        await appPage.mouse.down();
        await appPage.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:10});
        await appPage.mouse.up();
      }
      const assertFirst=async id=>assert.match(await rows.first().innerText(),new RegExp(id));
      await dragToTop();
      await assertFirst(ids[1]);
      await work.getByRole('button',{name:ids[1]+' 下移'}).click();
      await assertFirst(ids[0]);
      await work.getByRole('button',{name:ids[1]+' 上移'}).click();
      await assertFirst(ids[1]);
      const local=ms=>{const d=new Date(ms);return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,19)};
      const sample=Date.now();
      await work.locator('input[type=datetime-local]').nth(0).fill(local(sample+6500));
      assert.equal(await work.locator('input[type=datetime-local]').count(),1);
      assert.equal(await work.getByText('已选通知单编号',{exact:false}).count(),0);
      assert.equal(await work.getByText('已有学分',{exact:true}).count(),0);
      await work.getByRole('button',{name:'核对并确认计划'}).click();
      const dialog=work.getByRole('dialog');
      await dialog.getByText('确认整份演练计划').waitFor();
      assert.equal(await dialog.locator('li').count(),2);
      assert.match(await dialog.locator('li').first().innerText(),new RegExp(ids[1]));
      await dialog.getByRole('button',{name:'确认整份计划'}).click();
      await work.getByText('已核对本地清单，等待开始',{exact:true}).waitFor();
      await work.getByRole('button',{name:'取消计划并调整',exact:true}).waitFor();
      assert.ok(await work.getByRole('button',{name:ids[0]+' 上移'}).isDisabled());
      assert.ok(await rows.nth(1).locator('.enroll-grip').isDisabled());
      await dragToTop();
      await assertFirst(ids[1]);
      await work.getByRole('button',{name:'取消计划并调整',exact:true}).click();
      await work.getByText('演练已取消',{exact:true}).waitFor();
      assert.ok(!(await rows.nth(1).locator('.enroll-grip').isDisabled()));
      await dragToTop();
      await assertFirst(ids[0]);
      await work.locator('input[type=datetime-local]').nth(0).fill(local(Date.now()+4500));
      await work.getByRole('button',{name:'核对并确认计划'}).click();
      assert.match(await dialog.locator('li').first().innerText(),new RegExp(ids[0]));
      await dialog.getByRole('button',{name:'确认整份计划'}).click();
      await appPage.getByRole('button',{name:'插件中心',exact:true}).click();
      await appPage.getByRole('button',{name:'选课助手',exact:true}).click();
      await work.getByText('演练结束',{exact:true}).waitFor({timeout:8000});
      await work.getByText('同课程已有教学班，跳过',{exact:true}).waitFor();
      assert.equal(await work.getByText('模拟选中',{exact:true}).count(),1);
      assert.equal(await rows.first().getByText('模拟选中',{exact:true}).count(),1);
      console.log('PASS executable: pointer reorder, arrow reorder, confirmed order lock, cancellation unlock, and scheduled execution order');
    }

  } catch(e) { console.error(errors.join('\n')); throw e; }
} finally {
  if(browser) await browser.close();
  app.kill();
}
