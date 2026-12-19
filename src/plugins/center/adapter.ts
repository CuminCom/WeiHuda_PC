import type {InstalledPlugin, PluginCapability, PluginCatalogEntry, PluginCenterAdapter, PluginRuntimeContext} from './types';

const previewCatalog: PluginCatalogEntry[] = [{
  id:'hnu-course-evaluation',version:'0.1.0',name:'期终教学评价',publisher:'微湖大项目组',category:'教务工具',
  summary:'按课程整理期终评价草稿，并在确认后提交。',signature:'本地预览目录 · 未签名',
  permissions:[
    {capability:'ui.render',mode:'read',description:'在客户端内显示课程与评价表单。'},
    {capability:'campus.evaluation.read',mode:'read',description:'读取当前登录会话可评价任务及课程维度。'},
    {capability:'campus.evaluation.write',mode:'write',description:'仅在确认后按课程暂存评价，全部成功后提交任务。'},
  ],
}];

/** In-memory preview directory for UI integration without online release permissions. It cannot fetch/install executable packages. */
export class LocalPreviewPluginCenterAdapter implements PluginCenterAdapter {
  private catalog = previewCatalog;
  private installed = new Map<string,InstalledPlugin>();
  private initializedGrants = new Set<string>();
  async listCatalog(){return this.catalog.map(item=>({...item,permissions:item.permissions.map(permission=>({...permission}))}));}
  async getInstalled(){return [...this.installed.values()].map(item=>({...item,grantedCapabilities:[...item.grantedCapabilities]}));}
  async install(pluginId:string):Promise<InstalledPlugin>{
    const entry=this.catalog.find(item=>item.id===pluginId); if(!entry)throw new Error('插件不在本地预览目录中。');
    throw new Error(`“${entry.name}”仅为目录预览项；未提供已签名的 Wasm 包，不能安装或执行。`);
  }
  async uninstall(pluginId:string){this.installed.delete(pluginId);}
  async toggle(pluginId:string,enabled:boolean){const item=this.require(pluginId);if(item.enabled)this.initializedGrants.add(pluginId);if(enabled&&!item.enabled&&!this.initializedGrants.has(pluginId)){const entry=this.catalog.find(candidate=>candidate.id===pluginId);item.grantedCapabilities=entry?[...new Set(entry.permissions.map(permission=>permission.capability))]:[];this.initializedGrants.add(pluginId);}item.enabled=enabled;return {...item,grantedCapabilities:[...item.grantedCapabilities]};}
  async getPreviewReadOnly(){return false;}
  async getRuntimeContext(pluginId:string):Promise<PluginRuntimeContext>{const item=this.require(pluginId);if(!item.enabled)throw new Error('插件未启用。');throw new Error(`插件 ${item.id} 没有已验证的 Wasm 包。`);}
  async invokePluginCapability(){throw new Error('本地预览适配器不连接学校服务。');}
  async setCapability(pluginId:string,capability:PluginCapability,granted:boolean){const item=this.require(pluginId);this.initializedGrants.add(pluginId);item.grantedCapabilities=granted?[...new Set([...item.grantedCapabilities,capability])]:item.grantedCapabilities.filter(value=>value!==capability);return {...item,grantedCapabilities:[...item.grantedCapabilities]};}
  private require(id:string){const item=this.installed.get(id);if(!item)throw new Error('插件尚未安装。');return item;}
}
