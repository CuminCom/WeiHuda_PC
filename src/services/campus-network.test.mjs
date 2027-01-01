// Offline regression for the campus-network workspace. Uses a fresh headless Edge profile.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium, expect} from '@playwright/test';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

test('campus-network queries require native consent and preserve results only within the login',async()=>{
  const {outputFiles}=await build({
    stdin:{contents:`
      import {StrictMode} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Services} from './src/services/Services';
      import {useHttpQueries} from './src/services/httpQueries';
      const root=createRoot(document.getElementById('root'));
      window.calls=[];
      window.httpAllowed=false;
      window.enable='deferred';
      window.answers={
        card_balance:{id:'0000',balance:0,source:'iportal'},
        net_portal_usage:{value:'7.25',unit:'GB'},
        net_usage:{total_usage:'6GB',upload_usage:'1GB',download_usage:'5GB',
          base_package_amount:20,base_package_usage:6,base_package_usage_percentage:.3,base_package_surplus:14,
          extend_package_amount:0,extend_package_usage:0,extend_package_usage_percentage:0,extend_package_surplus:5},
        net_month_detail:{total:8 * 1024,upload:3 * 1024,download:5,items:[{app:'合成月记录',total:8}]},
        net_day_detail:{total:0,upload:0,download:0,items:[]},
        net_orders:[{time:'2026-11',should_pay:0,download_usage:1024},{time:'2026-10',total_usage_bytes:9 * 1024 ** 3}],
        net_overdue:0,net_lock:'Unlocked',electricity_compatible:{value:'8度',transport:'http'},
      };
      function Harness({call,allowed}) {
        const http=useHttpQueries(true,allowed,call);
        return <div data-http-disabled={!allowed&&!http.pending&&!http.failed}>
          <Services page="life" call={call} http={http.queries}
            httpPending={allowed&&http.pending} httpFailed={allowed&&http.failed}/>
        </div>;
      }
      let owner, call;
      window.mount=(login,allowed=false)=>{
        if(owner!==login) {
          owner=login;
          call=async(op,args)=>{
            window.calls.push([login,op,args]);
            if(op==='net_http_disable') return (window.httpAllowed=false);
            if(op==='net_http_enable') {
              if(window.enable==='error')throw Error('fixture');
              return new Promise(resolve=>{window.confirm=()=>{window.httpAllowed=true;resolve(true);};});
            }
            if((op.startsWith('net_')&&op!=='net_portal_usage'||op==='electricity_compatible')&&!window.httpAllowed) throw Error('unexpected HTTP request');
            if(!Object.hasOwn(window.answers,op)) throw Error('unexpected query '+op);
            if(typeof window.answers[op]==='function') return window.answers[op](args);
            if(window.answers[op]==='deferred')return new Promise((_,reject)=>{window.fail=()=>reject('life:net-usage:connect');});
            return window.answers[op];
          };
        }
        root.render(<StrictMode><Harness key={login} call={call} allowed={allowed}/></StrictMode>);
      };
      window.mount('A');`,loader:'tsx',resolveDir:process.cwd()},
    bundle:true,format:'iife',jsx:'automatic',write:false,loader:{'.css':'empty'},
  });
  const browser=await chromium.launch({
    executablePath:process.env.WH_TEST_BROWSER_PATH || (existsSync(edge)?edge:undefined),
    headless:true,args:['--disable-background-networking','--disable-component-update'],
  });
  try {
    const page=await browser.newPage({offline:true});
    await page.clock.setFixedTime(new Date('2026-12-07T04:00:00Z'));
    await page.setContent('<main id="root"></main>');
    await page.addScriptTag({content:outputFiles[0].text});
    const button=name=>page.getByRole('button',{name,exact:true});
    const httpHint=page.getByText('此项查询需要 HTTP。可在设置中开启。',{exact:true});
    const heading=name=>page.getByRole('heading',{name,exact:true});
    const result=name=>page.getByRole('region',{name:`${name}查询结果`,exact:true});
    const protectedOps=['net_usage','net_month_detail','net_day_detail','net_orders','net_overdue','net_lock','electricity_compatible'];
    const requests=()=>page.evaluate(()=>window.calls);
    const requestCount=async(login,op)=>(await requests()).filter(([owner,name])=>owner===login&&name===op).length;
    const pendingProtected=async()=> (await requests()).filter(([,op])=>protectedOps.includes(op));
    const httpDisabled=()=>expect(page.locator('[data-http-disabled]')).toHaveAttribute('data-http-disabled','true');
    assert.deepEqual(await pendingProtected(),[]);
    await button('校园网').click();
    await expect(result('已用流量（门户）')).toContainText('7.25 GB');
    await expect(heading('本月套餐')).toBeVisible();
    await expect(httpHint).toBeVisible();
    const menu=page.getByRole('navigation',{name:'校园网查询项目'});
    await expect(menu.getByRole('button')).toHaveText(['已用流量（门户）','按月用量','按日用量','网络账单','网络欠费','网络锁定状态']);
    for(const name of ['按月用量','按日用量','网络账单','网络欠费','网络锁定状态','已用流量（门户）']) {
      await menu.getByRole('button',{name,exact:true}).click();
      await expect(httpHint).toBeVisible();
    }
    assert.deepEqual(await pendingProtected(),[]);

    await page.evaluate(()=>{window.enable='error';window.mount('A',true);});
    await expect(page.getByRole('alert')).toContainText('未能应用 HTTP 查询设置');
    assert.deepEqual(await pendingProtected(),[]);
    const disableAfterError=await requestCount('A','net_http_disable');
    await page.evaluate(()=>window.mount('A',false));
    await expect(httpHint).toBeVisible();
    await expect.poll(()=>requestCount('A','net_http_disable')).toBe(disableAfterError+1);
    await httpDisabled();
    await expect(page.getByText('正在应用 HTTP 查询设置…',{exact:true})).toHaveCount(0);
    await page.evaluate(()=>{window.enable='deferred';window.mount('A',true);});
    await expect(page.getByText('正在应用 HTTP 查询设置…',{exact:true})).toBeVisible();
    await expect.poll(()=>requestCount('A','net_http_enable')).toBe(2);
    assert.deepEqual(await pendingProtected(),[]);
    await page.evaluate(()=>window.confirm());
    await expect(result('本月套餐')).toContainText('30%');
    await expect(result('本月套餐').getByRole('region',{name:'超额流量'})).toContainText('5 GB');
    assert.deepEqual(await pendingProtected(),[['A','net_usage',{}]]);
    assert.deepEqual((await requests()).filter(([,op])=>op==='net_http_enable'),[
      ['A','net_http_enable',{confirmed:true}],['A','net_http_enable',{confirmed:true}],
    ]);

    await page.evaluate(()=>{window.answers.net_usage='deferred';});
    await result('本月套餐').locator('..').getByRole('button',{name:'刷新',exact:true}).click();
    await expect(page.getByText(/刷新中 · 显示上次结果.*北京时间/)).toBeVisible();
    await expect(result('本月套餐')).toContainText('6GB');
    await page.evaluate(()=>window.fail());
    await expect(page.getByText(/刷新失败 · 显示上次结果.*北京时间/)).toBeVisible();
    await expect(result('本月套餐')).toContainText('6GB');

    for(const [name,message] of [
      ['按月用量','合成月记录'],['按日用量','本次查询没有记录'],['网络账单','2026-10'],
      ['网络欠费','¥0.00'],['网络锁定状态','未锁定'],
    ]) {
      await button(name).click();
      await expect(result(name)).toContainText(message);
      if (name==='网络账单') await expect(result(name).getByRole('cell',{name:'9 G',exact:true})).toBeVisible();
    }
    assert.deepEqual(await pendingProtected(),[
      ['A','net_usage',{}],['A','net_usage',{}],['A','net_month_detail',{year:2026,month:12}],
      ['A','net_day_detail',{year:2026,month:12,day:7}],['A','net_orders',{year:2026}],
      ['A','net_overdue',{}],['A','net_lock',{}],
    ]);
    await button('宿舍电量').click();
    await expect(result('宿舍剩余电量')).toContainText('8度');
    assert.deepEqual((await pendingProtected()).filter(([,op])=>op==='electricity_compatible'),[['A','electricity_compatible',{}]]);
    await button('校园卡').click();
    await expect(button('网络账单')).toHaveCount(0);
    await button('校园网').click();
    await expect(result('本月套餐')).toContainText('6GB');
    await expect(httpHint).toHaveCount(0);
    await page.evaluate(()=>window.fail());
    await expect(page.getByText(/刷新失败 · 显示上次结果.*北京时间/)).toBeVisible();

    await page.evaluate(()=>{window.answers.net_usage=()=>new Promise(resolve=>{window.releaseClosed=()=>resolve({total_usage:'关闭后旧记录',upload_usage:'0GB',download_usage:'0GB',base_package_surplus:0});});});
    await result('本月套餐').locator('..').getByRole('button',{name:'刷新',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>typeof window.releaseClosed)).toBe('function');
    const beforeClose=await pendingProtected();
    const disableBeforeClose=await requestCount('A','net_http_disable');
    await page.evaluate(()=>window.mount('A',false));
    await expect.poll(()=>requestCount('A','net_http_disable')).toBe(disableBeforeClose+1);
    await httpDisabled();
    await expect(httpHint).toBeVisible();
    await page.evaluate(()=>window.releaseClosed());
    await expect(page.getByText('关闭后旧记录')).toHaveCount(0);
    assert.deepEqual(await pendingProtected(),beforeClose);

    await page.evaluate(()=>{window.answers.net_usage=()=>new Promise(resolve=>{window.releaseOld=()=>resolve({total_usage:'账号 A 旧记录',upload_usage:'0GB',download_usage:'0GB',base_package_surplus:0});});window.enable='deferred';});
    await page.evaluate(()=>window.mount('A',true));
    await expect(page.getByText('正在应用 HTTP 查询设置…',{exact:true})).toBeVisible();
    await expect.poll(()=>requestCount('A','net_http_enable')).toBe(3);
    await page.evaluate(()=>window.confirm());
    await expect.poll(()=>page.evaluate(()=>typeof window.releaseOld)).toBe('function');
    await page.evaluate(()=>window.mount('B'));
    await expect.poll(()=>requestCount('B','net_http_disable')).toBe(1);
    await httpDisabled();
    await expect(heading('校园卡余额')).toBeVisible();
    await page.evaluate(()=>window.releaseOld());
    await expect(page.getByText('账号 A 旧记录')).toHaveCount(0);

    await button('校园网').click();
    await expect(httpHint).toBeVisible();
    await expect(result('本月套餐')).toHaveCount(0);
    assert.equal((await pendingProtected()).some(([login])=>login==='B'),false);
  } finally {
    await browser.close();
  }
});
