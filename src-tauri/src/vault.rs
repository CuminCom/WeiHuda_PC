use std::{fs,io,path::PathBuf,time::{SystemTime,UNIX_EPOCH}};
use hnu_query::cas::login::CasToken;
use serde::{Deserialize,Serialize};
use windows_sys::Win32::{Foundation::LocalFree,Security::Cryptography::{CryptProtectData,CryptUnprotectData,CRYPT_INTEGER_BLOB,CRYPTPROTECT_UI_FORBIDDEN}};

const STORE_ERR:&str="无法安全读写本机会话，请检查当前 Windows 用户的应用数据目录。";
pub const PRIVACY_POLICY_VERSION: &str = "2026-12-11";
#[derive(Serialize,Deserialize)]
struct Saved { account:String, cookie:String, #[serde(default="remember_legacy_session")] remember:bool, #[serde(default)] auto_relogin:Option<AutoReloginPolicy> }
fn remember_legacy_session()->bool{true}

#[derive(Clone,Copy,Debug,Deserialize,PartialEq,Serialize)]
#[serde(rename_all="snake_case")]
pub enum AutoReloginRetention { UntilLogout, Days30, Days90 }
impl AutoReloginRetention { pub fn expires_at(self,accepted_at:u64)->Option<u64>{match self{Self::UntilLogout=>None,Self::Days30=>Some(accepted_at.saturating_add(30*24*60*60)),Self::Days90=>Some(accepted_at.saturating_add(90*24*60*60))}} }
#[derive(Clone,Debug,Deserialize,PartialEq,Serialize)]
pub struct AutoReloginPolicy { pub account:String, pub retention:AutoReloginRetention, pub accepted_at:u64, pub expires_at:Option<u64>, pub privacy_policy_version:String }
impl AutoReloginPolicy {
    pub fn new(account:&str,retention:AutoReloginRetention,accepted_at:u64,privacy_policy_version:&str)->Self{Self{account:account.into(),retention,accepted_at,expires_at:retention.expires_at(accepted_at),privacy_policy_version:privacy_policy_version.into()}}
    pub fn is_usable(&self,account:&str,now:u64,privacy_policy_version:&str)->bool{self.account==account&&self.privacy_policy_version==privacy_policy_version&&self.expires_at.map_or(true,|expires_at|now<expires_at)}
}
pub fn now_epoch()->u64{SystemTime::now().duration_since(UNIX_EPOCH).map_or(0,|d|d.as_secs())}

pub struct SavedSession { pub token:CasToken, pub remember:bool, pub auto_relogin:Option<AutoReloginPolicy> }
fn crypt(bytes:&[u8],encrypt:bool)->Result<Vec<u8>,String>{
    if bytes.is_empty()||bytes.len()>1024*1024{return Err(STORE_ERR.into())}
    let input=CRYPT_INTEGER_BLOB{cbData:bytes.len() as u32,pbData:bytes.as_ptr() as *mut u8}; let mut output=CRYPT_INTEGER_BLOB{cbData:0,pbData:std::ptr::null_mut()};
    unsafe{let ok=if encrypt{CryptProtectData(&input,std::ptr::null(),std::ptr::null(),std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut output)}else{CryptUnprotectData(&input,std::ptr::null_mut(),std::ptr::null(),std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut output)};if ok==0||output.pbData.is_null(){return Err(STORE_ERR.into())}let result=std::slice::from_raw_parts(output.pbData,output.cbData as usize).to_vec();LocalFree(output.pbData.cast());Ok(result)}
}
#[derive(Clone)] pub struct Vault(pub PathBuf);
impl Vault {
 fn file(&self)->PathBuf{self.0.join("session.dpapi")}
 fn policy_file(&self)->PathBuf{self.0.join("auto-relogin.dpapi")}
 fn remove(path:PathBuf)->Result<(),String>{match fs::remove_file(path){Ok(())=>Ok(()),Err(e)if e.kind()==io::ErrorKind::NotFound=>Ok(()),Err(_)=>Err(STORE_ERR.into())}}
 pub fn clear_session(&self)->Result<(),String>{Self::remove(self.file()) .and(Self::remove(self.0.join("session.pending")))}
 pub fn clear_policy(&self)->Result<(),String>{Self::remove(self.policy_file())}
 pub fn clear(&self)->Result<(),String>{self.clear_session()?;self.clear_policy()}
 pub fn read(&self)->Result<Option<SavedSession>,String>{let path=self.file();let data=match fs::metadata(&path){Ok(m)if m.len()<=1024*1024=>fs::read(path).map_err(|_|STORE_ERR)?,Err(e)if e.kind()==io::ErrorKind::NotFound=>return Ok(None),_=>return Err(STORE_ERR.into())};let saved:Saved=serde_json::from_slice(&crypt(&data,false)?).map_err(|_|STORE_ERR)?;if saved.account.is_empty()||saved.cookie.is_empty(){return Err(STORE_ERR.into())}let auto=self.auto_relogin()?.or(saved.auto_relogin);Ok(Some(SavedSession{token:CasToken::from_cookie_unchecked(&saved.cookie,&saved.account),remember:saved.remember,auto_relogin:auto}))}
 pub fn save(&self,t:&CasToken,remember:bool)->Result<(),String>{self.save_session(t,remember)}
 pub fn save_session(&self,t:&CasToken,remember:bool)->Result<(),String>{let data=serde_json::to_vec(&Saved{account:t.stu_id().into(),cookie:t.cookie().into(),remember,auto_relogin:None}).map_err(|_|STORE_ERR)?;let encrypted=crypt(&data,true)?;fs::create_dir_all(&self.0).map_err(|_|STORE_ERR)?;self.clear_session()?;let temp=self.0.join("session.pending");fs::write(&temp,encrypted).map_err(|_|STORE_ERR)?;fs::rename(&temp,self.file()).map_err(|_|STORE_ERR.to_string())}
 pub fn save_auto_relogin(&self,policy:AutoReloginPolicy)->Result<(),String>{let saved=self.read()?.ok_or_else(||STORE_ERR.to_string())?;if saved.token.stu_id()!=policy.account{return Err(STORE_ERR.into())}self.save_session(&saved.token,saved.remember)?;let data=serde_json::to_vec(&policy).map_err(|_|STORE_ERR)?;let encrypted=crypt(&data,true)?;fs::create_dir_all(&self.0).map_err(|_|STORE_ERR)?;let temp=self.0.join("auto-relogin.pending");fs::write(&temp,encrypted).map_err(|_|STORE_ERR)?;fs::rename(&temp,self.policy_file()).map_err(|_|STORE_ERR.to_string())}
 pub fn auto_relogin(&self)->Result<Option<AutoReloginPolicy>,String>{let path=self.policy_file();let data=match fs::metadata(&path){Ok(m)if m.len()<=1024*1024=>fs::read(path).map_err(|_|STORE_ERR)?,Err(e)if e.kind()==io::ErrorKind::NotFound=>return Ok(None),_=>return Err(STORE_ERR.into())};serde_json::from_slice(&crypt(&data,false)?).map(Some).map_err(|_|STORE_ERR.into())}
    pub fn clear_auto_relogin(&self)->Result<(),String>{
        self.clear_policy()?;
        let Some(saved)=self.read()? else { return Ok(()); };
        if saved.remember { Ok(()) } else { self.clear_session() }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_roundtrip_and_clear() {
        let dir=std::env::temp_dir().join(format!("weihuda-dpapi-test-{}",std::process::id()));
        let v=Vault(dir.clone()); let t=CasToken::from_cookie_unchecked("synthetic-only-cookie","fixture");
        v.save(&t,true).unwrap(); assert!(!fs::read(v.file()).unwrap().windows(7).any(|s|s==b"fixture"));
        assert_eq!(v.read().unwrap().unwrap().token.cookie(),t.cookie()); v.clear().unwrap(); assert!(v.read().unwrap().is_none()); let _=fs::remove_dir(dir);
    }
    #[test] fn reject_bad_blob(){assert!(crypt(b"invalid",false).is_err())}
    #[test] fn retention_expiry_is_computed_from_acceptance(){let t=1_000;assert_eq!(AutoReloginRetention::UntilLogout.expires_at(t),None);assert_eq!(AutoReloginRetention::Days30.expires_at(t),Some(t+30*24*60*60));assert_eq!(AutoReloginRetention::Days90.expires_at(t),Some(t+90*24*60*60));}
}
