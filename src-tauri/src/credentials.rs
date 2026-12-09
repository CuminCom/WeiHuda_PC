use std::{ptr::{self, NonNull}, slice, str};
use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError},
    Security::Credentials::{
        CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW,
        CredDeleteW, CredFree, CredReadW, CredWriteW,
    },
};
use zeroize::{Zeroize, Zeroizing};

pub const STORE_ERROR: &str = "无法安全读写 Windows 凭据管理器。";
const ACCOUNT_LIMIT: usize = 48;
const PASSWORD_LIMIT: usize = 512;

pub fn valid_account(account: &str) -> bool {
    !account.is_empty() && account.len() <= ACCOUNT_LIMIT
        && account.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

pub fn valid_password(password: &str) -> bool {
    !password.is_empty() && password.len() <= PASSWORD_LIMIT
}

pub struct CredentialVault {
    target: Vec<u16>,
}

// CredReadW returns one allocation. Wipe its secret bytes before returning it to Windows.
struct Entry(NonNull<CREDENTIALW>);

impl Drop for Entry {
    fn drop(&mut self) {
        // SAFETY: Entry owns the block returned by a successful CredReadW.
        unsafe {
            let credential = self.0.as_ref();
            let size = credential.CredentialBlobSize;
            if size > 0 && size <= CRED_MAX_CREDENTIAL_BLOB_SIZE && !credential.CredentialBlob.is_null() {
                slice::from_raw_parts_mut(credential.CredentialBlob, size as usize).zeroize();
            }
            CredFree(self.0.as_ptr().cast());
        }
    }
}

impl CredentialVault {
    pub fn new(application_id: &str) -> Self {
        Self { target: format!("{application_id}/school-auto-login/v1").encode_utf16().chain(Some(0)).collect() }
    }

    fn read<T>(&self, extract: impl FnOnce(&str, &str) -> T) -> Result<Option<T>, &'static str> {
        let mut raw = ptr::null_mut();
        // SAFETY: target is NUL-terminated and raw is a writable out parameter.
        if unsafe { CredReadW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) } == 0 {
            return if unsafe { GetLastError() } == ERROR_NOT_FOUND { Ok(None) } else { Err(STORE_ERROR) };
        }
        let entry = Entry(NonNull::new(raw).ok_or(STORE_ERROR)?);
        // SAFETY: Entry keeps the returned structure and its blob alive for this read.
        let credential = unsafe { entry.0.as_ref() };
        let size = credential.CredentialBlobSize as usize;
        if size == 0 || size > ACCOUNT_LIMIT + 1 + PASSWORD_LIMIT || credential.CredentialBlob.is_null() {
            return Err(STORE_ERROR);
        }
        let blob = unsafe { slice::from_raw_parts(credential.CredentialBlob, size) };
        let (account, password) = str::from_utf8(blob).ok().and_then(|blob| blob.split_once('\0')).ok_or(STORE_ERROR)?;
        if !valid_account(account) || !valid_password(password) {
            return Err(STORE_ERROR);
        }
        Ok(Some(extract(account, password)))
    }

    pub fn account(&self) -> Result<Option<String>, &'static str> {
        self.read(|account, _| account.to_owned())
    }

    pub fn load(&self) -> Result<Option<(String, Zeroizing<String>)>, &'static str> {
        self.read(|account, password| (account.to_owned(), Zeroizing::new(password.to_owned())))
    }

    pub fn save(&self, account: &str, password: &str) -> Result<(), &'static str> {
        if !valid_account(account) || !valid_password(password) {
            return Err("请输入有效的学校账号密码。");
        }
        // The Generic credential blob is application-defined. The account goes in the
        // same entry as the password so a credential update cannot split the pair.
        let mut blob = Zeroizing::new(Vec::with_capacity(account.len() + 1 + password.len()));
        blob.extend_from_slice(account.as_bytes());
        blob.push(0);
        blob.extend_from_slice(password.as_bytes());
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: self.target.as_ptr().cast_mut(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..CREDENTIALW::default()
        };
        // SAFETY: both buffers are live for the call and CredWriteW only reads them.
        if unsafe { CredWriteW(&credential, 0) } != 0 { Ok(()) } else { Err(STORE_ERROR) }
    }

    pub fn clear(&self) -> Result<(), &'static str> {
        // SAFETY: target is NUL-terminated and names only this app's Generic entry.
        if unsafe { CredDeleteW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0
            || unsafe { GetLastError() } == ERROR_NOT_FOUND
        {
            Ok(())
        } else {
            Err(STORE_ERROR)
        }
    }
}
