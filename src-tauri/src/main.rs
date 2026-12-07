#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod reports;
mod vault;
mod queries;
use hnu_query::cas::{login::{AccountIssue,CasToken},tfa::{SMSResult,TFAToken,VerifyResult}};
use serde::Serialize;
use serde_json::Value;
use std::time::{Duration,Instant};
use tauri::{Manager,State};
use tokio::{sync::Mutex,time::timeout};
use vault::Vault;

const NET:&str="network: 连接学校失败。请检查校园网或学校 VPN；客户端要求目标服务支持有效的 HTTPS。";
const EXPIRED:&str="auth-expired: 学校登录已过期，请重新登录。";
const NOT_LOGGED:&str="not-logged-in: 尚未登录学校账号。";
#[derive(Serialize)] struct Auth { state:&'static str, account:String, message:Option<String> }
impl Auth { fn new(state:&'static str,account:&str,msg:Option<&str>)->Self{Self{state,account:account.into(),message:msg.map(String::from)}} }
struct Challenge {token:TFAToken,account:String,remember:bool,start:Instant}
#[derive(Default)] struct Session {active:Option<CasToken>,sms:Option<Challenge>, generation:u64}
struct AppState {session:Mutex<Session>, vault:Vault}
fn auth_error(e:hnu_query::Error<AccountIssue>)->String{
 use hnu_query::Error::*;match e{
 Network(_)=>NET,Other(AccountIssue::PasswordError)=>"学号或密码不正确。",Other(AccountIssue::PasswordShouldChange)=>"学校要求修改密码，请先前往学校个人门户修改。",Other(AccountIssue::AccountLocked)=>"学校账号已锁定，请到个人门户处理。",Other(AccountIssue::PhoneNotBound)=>"学校账号尚未绑定手机号，请先在个人门户绑定。",_=>"学校认证服务暂不可用或页面格式已改变。"}.into()
}
fn activate(st:&AppState,s:&mut Session,t:CasToken,remember:bool)->Result<Auth,String>{
 if t.cookie().trim().is_empty(){return Err("学校未返回有效的登录会话。".into())}
 if remember {st.vault.save(&t)?}
 let result=Auth::new("authenticated",t.stu_id(),None);s.active=Some(t);s.sms=None;s.generation=s.generation.wrapping_add(1);Ok(result)
}
#[tauri::command]
async fn auth_status(st:State<'_,AppState>)->Result<Auth,String>{
 let mut s=st.session.lock().await;
 if let Some(t)=&s.active{return Ok(Auth::new("authenticated",t.stu_id(),None))}
 if let Some(c)=&s.sms {if c.start.elapsed()<Duration::from_secs(300){return Ok(Auth::new("sms",&c.account,None))}s.sms=None;}
 let t=match st.vault.read(){Ok(Some(t))=>t,Ok(None)=>return Ok(Auth::new("guest","",None)),Err(_)=>{st.vault.clear()?;return Ok(Auth::new("guest","",Some("保存的会话不可用，请重新登录。")))}};
 // A decrypted blob is not proof of a currently valid campus session.
 match timeout(Duration::from_secs(12),t.get_ticket_url("https://cas.hnu.edu.cn/cas/login?service=https://pt.hnu.edu.cn/")).await {
 Ok(Ok(url)) if valid_restored_ticket(&url)=>activate(&st,&mut s,t,false), Ok(Ok(_))=>{st.vault.clear()?;Ok(Auth::new("guest","",Some(EXPIRED)))},Ok(Err(hnu_query::Error::Other(_)))=>{st.vault.clear()?;Ok(Auth::new("guest","",Some(EXPIRED)))},
 _=>Ok(Auth::new("guest","",Some("未能验证已保存的会话。连接校园网或 VPN 后重新打开应用，或重新登录。"))) }
}
#[tauri::command]
async fn login(account:String,password:String,remember:bool,st:State<'_,AppState>)->Result<Auth,String>{
 let account=account.trim();if account.is_empty() || account.len()>48 || !account.bytes().all(|c|c.is_ascii_alphanumeric()||b"-_.".contains(&c)) || password.is_empty() || password.len()>512{return Err("请输入有效的学校账号与密码。".into())}
 let mut s=st.session.lock().await;st.vault.clear()?;s.active=None;s.sms=None;s.generation=s.generation.wrapping_add(1);
 let result=timeout(Duration::from_secs(24),CasToken::acquire_by_login(account,&password)).await;drop(password);
 match result.map_err(|_|NET)? {Ok(t)=>activate(&st,&mut s,t,remember), Err(hnu_query::Error::Other(AccountIssue::TFARequired(t)))=>{
 let msg=match timeout(Duration::from_secs(12),t.send_sms()).await.map_err(|_|NET)?.map_err(auth_error)?{SMSResult::Success=>"验证码已发送至学校绑定手机。",SMSResult::Valid=>"请使用绑定手机上仍有效的验证码。",SMSResult::Other(_)=>return Err("学校未能发送验证码，请稍后重试。".into())};
 s.sms=Some(Challenge{token:t,account:account.into(),remember,start:Instant::now()});Ok(Auth::new("sms",account,Some(msg))) },Err(e)=>Err(auth_error(e))}
}
#[tauri::command]
async fn verify(code:String,st:State<'_,AppState>)->Result<Auth,String>{
 if !(4..=8).contains(&code.len()) || !code.bytes().all(|c|c.is_ascii_digit()){return Err("请输入手机收到的数字验证码。".into())}
 let mut s=st.session.lock().await;let c=s.sms.take().ok_or(EXPIRED)?;if c.start.elapsed()>Duration::from_secs(300){return Err(EXPIRED.into())}
 let outcome=timeout(Duration::from_secs(24),c.token.clone().verify(&code)).await;drop(code);
 match outcome{Ok(Ok(VerifyResult::Success(t)))=>activate(&st,&mut s,t,c.remember),Ok(Ok(VerifyResult::CodeError(t)))=>{s.sms=Some(Challenge{token:t,..c});Err("验证码不正确，请重新输入。".into())},Ok(Ok(VerifyResult::Expired))=>Err(EXPIRED.into()),Ok(Err(e))=>{s.sms=Some(c);Err(auth_error(e))},Err(_)=>{s.sms=Some(c);Err(NET.into())}}
}
#[tauri::command]
async fn logout(st:State<'_,AppState>)->Result<(),String>{let mut s=st.session.lock().await;s.generation=s.generation.wrapping_add(1);s.active=None;s.sms=None;st.vault.clear()}
#[tauri::command]
async fn query(op:String,args:Value,st:State<'_,AppState>)->Result<Value,String>{
 let (t,epoch)={let s=st.session.lock().await;(s.active.clone().ok_or(NOT_LOGGED)?,s.generation)};
 let work=queries::query(&t,&op,args); // Life operations have per-stage timeouts and safe diagnostic codes.
 let r=if queries::has_life_timeouts(&op){work.await}else{timeout(Duration::from_secs(35),work).await.map_err(|_|NET.to_string())?};
 let mut s=st.session.lock().await;if s.generation!=epoch{return Err("账号已切换，本次查询已取消。".into())}
 if r.as_ref().is_err_and(|e|e.starts_with("auth-expired:")){s.active=None;s.generation=s.generation.wrapping_add(1);st.vault.clear()?;}r
}
fn valid_restored_ticket(raw:&str)->bool {
    tauri::Url::parse(raw).is_ok_and(|url|url.host_str()==Some("pt.hnu.edu.cn") && matches!(url.scheme(),"https"|"http") && url.query_pairs().any(|(k,v)|k=="ticket" && !v.is_empty()))
}
#[tauri::command]
fn open_reference(url:String)->Result<(),String>{
    const APPROVED:[&str;12]=[
        "https://mail.hnu.edu.cn/", "https://pt.hnu.edu.cn/", "https://its.hnu.edu.cn/fwzn/xsfwlink/hdyx.htm", "https://hqfw.hnu.edu.cn/info/1010/1129.htm", "https://its.hnu.edu.cn/fwzn/xsfwlink/xywyw.htm",
        "https://jwc.hnu.edu.cn/info/1126/11943.htm","https://jwc.hnu.edu.cn/info/1172/14651.htm",
        "https://www.moe.gov.cn/jyb_xxgk/xxgk/neirong/fenlei/sxml_twyjy/twyjy_tyws/tyws_xgzc/201407/t20140708_171692.html",
        "https://www.csh.moe.edu.cn/wtzx/bz/20141226/2c909e854a84301a014a8440b4d2000f.html",
        "https://spe.hnu.edu.cn/xy/jxdw/jxsyzx_x_.htm", "https://github.com/qnxg/hnu_query", "https://github.com/CuminCom/WeiHuda_PC"
    ];
    if !APPROVED.contains(&url.as_str()){return Err("未列入可信来源的链接。".into())}
    let target:Vec<u16>=url.encode_utf16().chain(Some(0)).collect();
    let result=unsafe{windows_sys::Win32::UI::Shell::ShellExecuteW(std::ptr::null_mut(),std::ptr::null(),target.as_ptr(),std::ptr::null(),std::ptr::null(),1)};
    if (result as isize)<=32{return Err("无法启动默认浏览器，可复制来源地址后查看。".into())}Ok(())
}
#[cfg(test)] mod auth_tests {use super::*;
#[test] fn restored_ticket_must_target_the_portal(){assert!(valid_restored_ticket("https://pt.hnu.edu.cn/?ticket=synthetic"));assert!(!valid_restored_ticket("https://cas.hnu.edu.cn/cas/login"));assert!(!valid_restored_ticket("https://pt.hnu.edu.cn.example.org/?ticket=x"));assert!(!valid_restored_ticket("https://pt.hnu.edu.cn/"));}
}
fn main(){tauri::Builder::default().setup(|app|{app.manage(AppState{session:Mutex::new(Session::default()),vault:Vault(app.path().app_local_data_dir()?)});Ok(())}).invoke_handler(tauri::generate_handler![auth_status,login,verify,logout,query,open_reference,reports::save_diagnostics]).run(tauri::generate_context!()).expect("无法启动校园桌面");}
