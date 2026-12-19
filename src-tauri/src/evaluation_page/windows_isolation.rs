//! Real WebView2 regression test. No school pages, saved sessions, or credentials.
use super::*;
use std::{io::{Read, Write}, net::TcpListener, sync::mpsc, time::{Duration, Instant}};

fn fixture() -> (Url, mpsc::Receiver<String>, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let (tx, rx) = mpsc::channel();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut reports = 0;
        while Instant::now() < deadline && reports < 2 {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(15));
                continue;
            };
            stream.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
            let mut request = [0; 4096];
            let Ok(count) = stream.read(&mut request) else { continue; };
            let req = String::from_utf8_lossy(&request[..count]);
            let path = req.split_ascii_whitespace().nth(1).unwrap_or("");
            let body = if path == "/" { r#"<!doctype html><meta charset=utf-8><script>
                async function probe(name) {
                    try {
                        const invoke = window.__TAURI_INTERNALS__?.invoke;
                        if (!invoke) return 'no-bridge';
                        await Promise.race([invoke(name), new Promise((_, reject) => setTimeout(reject, 1500, 'timeout'))]);
                        return 'allowed';
                    } catch (error) { return error === 'timeout' ? 'timeout' : 'denied'; }
                }
                (async () => {
                    const storage = localStorage.getItem('child-marker') ? 'reused' : 'fresh';
                    localStorage.setItem('child-marker', 'fixture');
                    const custom = await probe('plugin_evaluation_preview_mode');
                    const core = await probe('plugin:app|version');
                    await fetch('/result/' + storage + '/' + custom + '/' + core);
                })();
                </script>"# } else { "" };
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            if path.starts_with("/result/") { let _ = tx.send(path.to_owned()); reports += 1; }
        }
    });
    (url, rx, server)
}

#[test]
#[ignore = "starts a real, hidden Windows WebView2 window with a loopback-only fixture"]
fn windows_child_uses_separate_storage_and_has_no_app_commands() {
    let (url, rx, server) = fixture();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let temp = std::env::temp_dir().join(format!("weihuda-webview-fixture-{}", std::process::id()));
    let app = tauri::Builder::default().any_thread()
        .invoke_handler(tauri::generate_handler![crate::plugin_evaluation_preview_mode])
        .build(context).unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
        .data_directory(temp.join("main")).incognito(true).visible(false).build().unwrap();
    let window = app.get_window("main").unwrap();
    let handle = app.handle().clone();
    let (tx, outcome) = mpsc::channel();
    let mut worker = None;
    let mut worker_receiver = Some(rx);
    let deadline_handle = handle.clone();
    let (stop, finished) = mpsc::channel::<()>();
    let watchdog = std::thread::spawn(move || {
        if finished.recv_timeout(Duration::from_secs(45)).is_err() { deadline_handle.exit(1); }
    });
    let code = app.run_return(move |_, event| {
        if !matches!(event, tauri::RunEvent::Ready) || worker.is_some() { return; }
        let (main, window, handle, url, temp, tx) = (main.clone(), window.clone(), handle.clone(), url.clone(), temp.clone(), tx.clone());
        // Move the receiver out only once, after the event loop is ready.
        let rx = worker_receiver.take().unwrap();
        worker = Some(std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let cookie = |name| cookie::Cookie::build((name, "fixture")).domain("127.0.0.1").path("/").build();
                let has_cookie = |cookies: Vec<cookie::Cookie<'static>>, name| cookies.iter().any(|c| c.name() == name);
                main.set_cookie(cookie("main_marker")).unwrap();
                assert!(has_cookie(main.cookies_for_url(url.clone()).unwrap(), "main_marker"));
                for index in 0..2 {
                    let origin = url.origin();
                    let (child, profile) = open_isolated(&window, url.clone(), temp.join("child"), move |u| u.origin() == origin).unwrap();
                    let report = rx.recv_timeout(Duration::from_secs(12)).expect("fixture JS did not report");
                    let fields: Vec<_> = report.trim_start_matches("/result/").split('/').collect();
                    assert_eq!(fields.len(), 3);
                    assert_eq!(fields[0], "fresh", "child localStorage was reused");
                    assert!(fields[1..].iter().all(|v| matches!(*v, "denied" | "no-bridge")), "unexpected IPC probe result: {report}");
                    let cookies = child.cookies_for_url(url.clone()).unwrap();
                    assert!(!has_cookie(cookies.clone(), "main_marker"));
                    assert!(!has_cookie(cookies, "child_marker"));
                    if index == 0 {
                        child.set_cookie(cookie("child_marker")).unwrap();
                        assert!(has_cookie(child.cookies_for_url(url.clone()).unwrap(), "child_marker"));
                        assert!(!has_cookie(main.cookies_for_url(url.clone()).unwrap(), "child_marker"));
                    }
                    close(&window, &handle, Some(profile)).unwrap();
                    assert!(window.get_webview(LABEL).is_none());
                }
            }));
            let succeeded = result.is_ok();
            let _ = tx.send(result);
            handle.exit(i32::from(!succeeded));
        }));
    });
    let _ = stop.send(());
    watchdog.join().unwrap();
    server.join().unwrap();
    if let Err(panic) = outcome.try_recv().expect("WebView2 fixture did not finish") { std::panic::resume_unwind(panic); }
    assert_eq!(code, 0);
}
