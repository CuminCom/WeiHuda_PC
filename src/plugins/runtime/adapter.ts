import type {InstalledPlugin, PluginCapability, PluginCenterAdapter, PluginRuntimeContext} from '../center/types';
export interface RuntimeDirectoryAdapter extends PluginCenterAdapter {
 listCatalog():ReturnType<PluginCenterAdapter['listCatalog']>;
 install(pluginId:string,confirmed:true):ReturnType<PluginCenterAdapter['install']>;
 uninstall(pluginId:string,confirmed:true):ReturnType<PluginCenterAdapter['uninstall']>;
 toggle(pluginId:string,enabled:boolean,confirmed:true):ReturnType<PluginCenterAdapter['toggle']>;
 getInstalled():ReturnType<PluginCenterAdapter['getInstalled']>;
 invokePluginCapability(pluginId:string,capability:PluginCapability,operation:string,payload:unknown):ReturnType<PluginCenterAdapter['invokePluginCapability']>;
 getRuntimeContext(pluginId:string):Promise<PluginRuntimeContext>;
 setCapability?(pluginId:string,capability:PluginCapability,granted:boolean,confirmed:true):Promise<InstalledPlugin>;
}
