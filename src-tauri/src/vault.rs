use std::{fs,io,path::PathBuf};
use hnu_query::cas::login::CasToken;
use serde::{Deserialize,Serialize};
use windows_sys::Win32::{Foundation::LocalFree,Security::Cryptography::{CryptProtectData,CryptUnprotectData,CRYPT_INTEGER_BLOB,CRYPTPROTECT_UI_FORBIDDEN}};

const STORE_ERR:&str="无法安全读写本机会话，请检查当前 Windows 用户的应用数据目录。";
#[derive(Serialize,Deserialize)]
struct Saved {
    account: String,
    cookie: String,
    #[serde(default = "remember_legacy_session")]
    remember: bool,
}

fn remember_legacy_session() -> bool { true }

pub struct SavedSession {
    pub token: CasToken,
    pub remember: bool,
}
fn crypt(bytes:&[u8], encrypt:bool)->Result<Vec<u8>,String>{
    if bytes.is_empty() || bytes.len()>1024*1024 {return Err(STORE_ERR.into())}
    let input=CRYPT_INTEGER_BLOB{cbData:bytes.len() as u32,pbData:bytes.as_ptr() as *mut u8};
    let mut output=CRYPT_INTEGER_BLOB{cbData:0,pbData:std::ptr::null_mut()};
    // DPAPI without LOCAL_MACHINE binds the blob to the current Windows user account.
    // Windows allocates the output with LocalAlloc; always release it with LocalFree.
    unsafe {
        let ok=if encrypt{CryptProtectData(&input,std::ptr::null(),std::ptr::null(),std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut output)}else{CryptUnprotectData(&input,std::ptr::null_mut(),std::ptr::null(),std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut output)};
        if ok==0 || output.pbData.is_null(){return Err(STORE_ERR.into())}
        let result=std::slice::from_raw_parts(output.pbData,output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast()); Ok(result)
    }
}
#[derive(Clone)]
pub struct Vault(pub PathBuf);
impl Vault {
    fn file(&self)->PathBuf{self.0.join("session.dpapi")}
    pub fn clear(&self)->Result<(),String>{
        for path in [self.file(),self.0.join("session.pending")] { match fs::remove_file(path){ Ok(())=>(), Err(e) if e.kind()==io::ErrorKind::NotFound=>(),Err(_)=>return Err(STORE_ERR.into()) } } Ok(())
    }
    pub fn read(&self)->Result<Option<SavedSession>,String>{
        let path=self.file(); let data=match fs::metadata(&path){Ok(m) if m.len()<=1024*1024=>fs::read(path).map_err(|_|STORE_ERR)?,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(None),_=>return Err(STORE_ERR.into())};
        let saved:Saved=serde_json::from_slice(&crypt(&data,false)?).map_err(|_|STORE_ERR)?;
        if saved.account.is_empty() || saved.cookie.is_empty(){return Err(STORE_ERR.into())}
        Ok(Some(SavedSession { token: CasToken::from_cookie_unchecked(&saved.cookie, &saved.account), remember: saved.remember }))
    }
    pub fn save(&self,t:&CasToken,remember:bool)->Result<(),String>{
        let data=serde_json::to_vec(&Saved{account:t.stu_id().into(),cookie:t.cookie().into(),remember}).map_err(|_|STORE_ERR)?;
        let encrypted=crypt(&data,true)?; fs::create_dir_all(&self.0).map_err(|_|STORE_ERR)?;
        self.clear()?; let temp=self.0.join("session.pending"); fs::write(&temp,encrypted).map_err(|_|STORE_ERR)?;
        fs::rename(&temp,self.file()).map_err(|_|STORE_ERR.to_string())
    }
}
#[cfg(test)] mod tests {use super::*;
#[test] fn private_roundtrip_and_clear(){let dir=std::env::temp_dir().join(format!("weihuda-dpapi-test-{}",std::process::id()));let v=Vault(dir.clone());let t=CasToken::from_cookie_unchecked("synthetic-only-cookie","fixture");v.save(&t,true).unwrap();assert!(!fs::read(v.file()).unwrap().windows(7).any(|s|s==b"fixture"));assert_eq!(v.read().unwrap().unwrap().token.cookie(),t.cookie());v.clear().unwrap();assert!(v.read().unwrap().is_none());let _=fs::remove_dir(dir);}
#[test] fn reject_bad_blob(){assert!(crypt(b"invalid",false).is_err());}
}
