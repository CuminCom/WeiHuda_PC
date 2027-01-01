import {invoke,isTauri,type Channel} from '@tauri-apps/api/core';
import type {AutoReloginRetention} from './privacyPolicy';
export type Auth={
 state:'guest'|'authenticated'|'sms', account:string, message?:string,
 autoRelogin?:boolean, autoReloginRetention?:AutoReloginRetention,
 autoReloginExpiresAt?:number, autoReloginConsentRequired?:boolean,
};
function native<T>(command:string,args?:Record<string,unknown>):Promise<T>{
 if(!isTauri())return Promise.reject(new Error('浏览器预览不能连接校园服务，请打开 Windows 客户端。'));
 return invoke<T>(command,args).catch(e=>{throw new Error(typeof e==='string'?e:'操作未完成，请重试。')});
}
export const status=()=>!isTauri()?Promise.resolve<Auth>({state:'guest',account:''}):native<Auth>('auth_status');
export const login=(account:string,password:string,remember:boolean)=>native<Auth>('login',{account,password,remember});
export const verify=(code:string)=>native<Auth>('verify',{code});
export const enableAutoRelogin=(password:string,retention:AutoReloginRetention,privacyPolicyVersion:string)=>native<Auth>('enable_auto_relogin',{password,retention,privacyPolicyVersion});
export const setAutoReloginRetention=(retention:AutoReloginRetention,privacyPolicyVersion:string)=>native<Auth>('set_auto_relogin_retention',{retention,privacyPolicyVersion});
export const disableAutoRelogin=()=>native<Auth>('disable_auto_relogin');
export const resumeLogin=()=>native<Auth>('resume_login');
export const clearSession=()=>native<Auth>('clear_session');
export const logout=()=>native<void>('logout');
export const call=(op:string,args:Record<string,unknown>={})=>native<unknown>('query',{op,args});
export type QuerySnapshot = {key:string; time:number; value:unknown};
export const readQuerySnapshots = () => native<QuerySnapshot[]>('query_snapshot_read');
export const writeQuerySnapshot = (key:string, time:number, value:unknown) => native<void>('query_snapshot_write', {key, time, value});
export const clearQuerySnapshots = (expectedAccount?:string) => native<void>('clear_query_snapshots', {expectedAccount:expectedAccount ?? null});

export const saveReport=(text:string)=>native<boolean>('save_diagnostics',{text});

export type UpdateInfo = {version: string; canInstall: boolean};
export type UpdateProgress = {stage: 'downloading'; percent: number} | {stage: 'verifying' | 'installing'};
// The native updater skips checks under the same offline-preview build flag.
export const isOfflinePreview = () => native<boolean>('plugin_preview_read_only');
export const checkForUpdate = () => native<UpdateInfo | null>('check_for_update');
export const installUpdate = (version: string, progress: Channel<UpdateProgress>) => native<void>('install_update', {version, progress});
