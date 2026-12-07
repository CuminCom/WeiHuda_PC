use std::{ffi::OsString,os::windows::ffi::OsStringExt,path::PathBuf};
use windows_sys::Win32::UI::Controls::Dialogs::*;

// The caller cannot provide a file path; only the Windows Save As picker can. Extension
// is strictly .txt, no explorer launch, shell invocation or network upload follows.
#[tauri::command]
pub async fn save_diagnostics(window:tauri::WebviewWindow,text:String)->Result<bool,String>{
    if window.label()!="main" || text.len()>80_000 || !text.starts_with("微湖大 · 脱敏诊断日志\n") {return Err("不是有效的诊断预览。".into())}
    let hwnd=window.hwnd().map_err(|_|"窗口不可用。")?.0 as usize;
    tauri::async_runtime::spawn_blocking(move||save(hwnd,text)).await.map_err(|_|"保存操作未完成。".to_string())?
}
fn save(owner:usize,text:String)->Result<bool,String>{
    let mut name=vec![0u16;32768];let start:Vec<_>="微湖大-诊断日志.txt".encode_utf16().collect();name[..start.len()].copy_from_slice(&start);
    let filter:Vec<_>="文本文件 (*.txt)\0*.txt\0\0".encode_utf16().collect();let ext:Vec<_>="txt\0".encode_utf16().collect();let title:Vec<_>="保存脱敏诊断日志\0".encode_utf16().collect();
    let mut dialog=OPENFILENAMEW {lStructSize:std::mem::size_of::<OPENFILENAMEW>() as u32,hwndOwner:owner as _,lpstrFile:name.as_mut_ptr(),nMaxFile:name.len() as u32,lpstrFilter:filter.as_ptr(),nFilterIndex:1,lpstrTitle:title.as_ptr(),lpstrDefExt:ext.as_ptr(),Flags:OFN_EXPLORER|OFN_NOCHANGEDIR|OFN_OVERWRITEPROMPT|OFN_PATHMUSTEXIST,..Default::default()};
    // All buffers stay alive until the modal Windows picker returns.
    if unsafe{GetSaveFileNameW(&mut dialog)}==0{return if unsafe{CommDlgExtendedError()}==0{Ok(false)}else{Err("无法打开文件选择器。".into())}}
    let len=name.iter().position(|v|*v==0).ok_or("文件名无效。")?;let path=PathBuf::from(OsString::from_wide(&name[..len]));
    if !path.extension().and_then(|s|s.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("txt")){return Err("仅支持 .txt 文本文件。".into())}
    std::fs::write(path,text.as_bytes()).map_err(|_|"无法写入选定文件。")?;Ok(true)
}
