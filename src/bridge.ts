import {invoke,isTauri,type Channel} from '@tauri-apps/api/core';
export type Auth={state:'guest'|'authenticated'|'sms',account:string,message?:string,autoRelogin?:boolean};
function native<T>(command:string,args?:Record<string,unknown>):Promise<T>{
 if(!isTauri())return Promise.reject(new Error('当前是浏览器预览。请打开 Windows 客户端，才能连接校园服务。'));
 return invoke<T>(command,args).catch(e=>{throw new Error(typeof e==='string'?e:'本机服务未能完成操作，请重试。')});
}
export const status=()=>!isTauri()?Promise.resolve<Auth>({state:'guest',account:''}):native<Auth>('auth_status');
export const login=(account:string,password:string,remember:boolean)=>native<Auth>('login',{account,password,remember});
export const verify=(code:string)=>native<Auth>('verify',{code});
export const enableAutoRelogin=(password:string)=>native<boolean>('enable_auto_relogin',{password});
export const disableAutoRelogin=()=>native<boolean>('disable_auto_relogin');
export const resumeLogin=()=>native<Auth>('resume_login');
export const clearSession=()=>native<Auth>('clear_session');
export const logout=()=>native<void>('logout');
export const call=(op:string,args:Record<string,unknown>={})=>native<unknown>('query',{op,args});

export const saveReport=(text:string)=>native<boolean>('save_diagnostics',{text});

export type UpdateInfo = {version: string; canInstall: boolean};
export type UpdateProgress = {stage: 'downloading'; percent: number} | {stage: 'verifying' | 'installing'};
export const checkForUpdate = () => native<UpdateInfo | null>('check_for_update');
export const installUpdate = (version: string, progress: Channel<UpdateProgress>) => native<void>('install_update', {version, progress});
