import {expect, layout, nav, test, type Args, type Desktop} from './desktop-fixture';

const id='fixture-installed', localName='离线已装工具';
const unsupportedName='未在本机安装的目录工具';
const directoryEntry={id:'fixture-directory',version:'2.0.0',name:unsupportedName,summary:'已验签目录的合成条目',publisher:'离线测试',category:'测试',signature:'目录已通过官方签名验证',permissions:[]};

function localPlugins(d:Desktop, withDeclarations=true){
  let present=true,enabled=true,granted=true;
  const operations:{cmd:string;args:Args}[]=[];
  const installed=()=>({
    id,name:localName,version:'1.2.3',enabled,grantedPermissions:['ui',...(granted?['evaluation_read']:[])],
    ...(withDeclarations?{declaredPermissions:['ui','evaluation_read']}:{}),
  });
  d.commandHooks.set('plugin_list_installed',()=>present?[installed()]:[]);
  for(const cmd of ['plugin_set_enabled','plugin_set_permission','plugin_uninstall'])d.commandHooks.set(cmd,args=>{
    expect(args.pluginId).toBe(id);
    expect(args.confirmation).toEqual({confirmed:true});
    operations.push({cmd,args});
    if(cmd==='plugin_set_enabled')enabled=args.enabled===true;
    if(cmd==='plugin_set_permission'){
      expect(args.capability).toBe('evaluation_read');
      granted=args.granted===true;
    }
    if(cmd==='plugin_uninstall')present=false;
    return present?installed():null;
  });
  return operations;
}

for(const mode of ['hanging','timeout','signature error','empty','missing local plugin'] as const){
  test(`offline plugin center manages the installed version with directory ${mode}`,async({page:p,desktop:d})=>{
    const release=Promise.withResolvers<never[]>();
    const operations=localPlugins(d,mode!=='missing local plugin'); // legacy native fixture without declarations
    d.commandHooks.set('plugin_catalog',()=>{
      if(mode==='hanging')return release.promise;
      if(mode==='timeout')throw '无法读取插件目录。';
      if(mode==='signature error')throw '插件目录签名验证失败。';
      return mode==='empty'?[]:[directoryEntry];
    });
    try{
      await d.open();
      await nav(p,'插件中心').press('Enter');
      const local=p.getByRole('region',{name:'已安装',exact:true});
      const online=p.getByRole('region',{name:'发现 / 更新',exact:true});
      const dialog=p.getByRole('alertdialog');
      await expect(local.getByRole('heading',{name:localName})).toBeVisible();
      await expect(local.getByText('安装版本 1.2.3',{exact:true})).toBeVisible();
      await expect(local.getByText('已启用',{exact:true})).toBeVisible();
      if(mode==='hanging')await expect(online.getByRole('status')).toHaveText('正在读取插件目录…');
      if(mode==='timeout')await expect(online.getByRole('alert')).toContainText('在线目录不可用');
      if(mode==='signature error')await expect(online.getByRole('alert')).toContainText('插件目录签名验证失败');
      if(mode==='empty')await expect(online.getByRole('status')).toContainText('在线目录不可用');
      if(mode==='missing local plugin')await expect(online.getByRole('heading',{name:unsupportedName})).toBeVisible();
      await expect(online.getByRole('heading',{name:localName})).toHaveCount(0);
      await expect(online.getByRole('button',{name:/^(更新|重新安装)$/})).toHaveCount(0);
      await expect(online.getByRole('button',{name:'安装',exact:true})).toHaveCount(mode==='missing local plugin'?1:0);

      await local.getByRole('button',{name:'停用',exact:true}).press('Enter');
      await expect(dialog.getByRole('button',{name:'取消'})).toBeFocused();
      expect(operations).toHaveLength(0);
      await p.keyboard.press('Tab');
      await expect(dialog.getByRole('button',{name:'停用'})).toBeFocused();
      await p.keyboard.press('Enter');
      await expect(local.getByText('已停用',{exact:true})).toBeVisible();

      await local.getByText('查看已安装权限',{exact:true}).press('Enter');
      const grant=local.getByRole('checkbox',{name:'允许读取本人评教任务'});
      await expect(grant).toBeChecked();
      await grant.press('Space');
      expect(operations).toHaveLength(1);
      await dialog.getByRole('button',{name:'撤销'}).press('Enter');
      if(mode==='missing local plugin')await expect(grant).toHaveCount(0);
      else await expect(grant).not.toBeChecked();
      expect(operations.map(item=>item.cmd)).toEqual(['plugin_set_enabled','plugin_set_permission']);
      expect(operations[1].args).toMatchObject({granted:false});

      const uninstall=local.getByRole('button',{name:'卸载',exact:true});
      await uninstall.press('Enter');
      await expect(dialog.getByText(/此操作不可撤销/)).toBeVisible();
      await p.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(operations).toHaveLength(2);
      await expect(uninstall).toBeFocused();
      await p.keyboard.press('Enter');
      await dialog.getByRole('button',{name:'卸载'}).press('Enter');
      await expect(local.getByText('没有已安装插件',{exact:true})).toBeVisible();
      expect(operations.map(item=>item.cmd)).toEqual(['plugin_set_enabled','plugin_set_permission','plugin_uninstall']);
      expect(d.seen.filter(item=>item.cmd==='plugin_install')).toHaveLength(0);
      if(mode==='hanging')await expect(online.getByRole('status')).toHaveText('正在读取插件目录…');
      await layout(p);
    }finally{release.resolve([]);}
  });
}

test('local inventory failure is not an empty inventory, and stale online actions disappear on catalog failure',async({page:p,desktop:d})=>{
  let localFailure=true, catalogFailure=false;
  d.commandHooks.set('plugin_list_installed',()=>{
    if(localFailure)throw '无法访问本机插件存储。';
    return [{id,name:localName,version:'1.2.3',enabled:false,grantedPermissions:['ui']}];
  });
  d.commandHooks.set('plugin_catalog',()=>{
    if(catalogFailure)throw '插件目录签名验证失败。';
    return [{...directoryEntry,id,name:localName}];
  });
  await d.open();
  await nav(p,'插件中心').press('Enter');
  const local=p.getByRole('region',{name:'已安装',exact:true});
  const online=p.getByRole('region',{name:'发现 / 更新',exact:true});
  await expect(local.getByRole('alert')).toContainText('本机清单读取失败');
  await expect(local.getByText('没有已安装插件',{exact:true})).toHaveCount(0);
  await expect(online.getByRole('heading',{name:localName})).toBeVisible();
  await expect(online.getByRole('button',{name:/^(安装|更新|重新安装)$/})).toHaveCount(0);

  localFailure=false;
  await local.getByRole('button',{name:'重试'}).press('Enter');
  await expect(local.getByText('安装版本 1.2.3',{exact:true})).toBeVisible();
  await expect(online.getByRole('button',{name:'更新',exact:true})).toBeEnabled();
  catalogFailure=true;
  await online.getByRole('button',{name:'检查更新',exact:true}).press('Enter');
  await expect(online.getByRole('alert')).toContainText('插件目录签名验证失败');
  await expect(online.getByRole('button',{name:'更新',exact:true})).toHaveCount(0);
  await expect(local.getByRole('button',{name:'卸载',exact:true})).toBeEnabled();
  expect(d.seen.filter(item=>item.cmd==='plugin_install')).toHaveLength(0);
});
