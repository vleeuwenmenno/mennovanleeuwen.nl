//! For desktop/test only (feature `e2e`): runs each line sent to the socket $MVL_AGENTS_E2E as
//! JavaScript in the page and answers with its JSON result. Not in a build for people.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use tauri::AppHandle;

pub fn start(app: &AppHandle) {
    let Some(path) = std::env::var_os("MVL_AGENTS_E2E") else { return };
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(path).expect("e2e socket");
    let app = app.clone();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut line = String::new();
            let _ = BufReader::new(&stream).read_line(&mut line);
            let (tx, rx) = std::sync::mpsc::channel();
            let answer = match crate::window(&app).map(|w| w.eval_with_callback(line, move |r| drop(tx.send(r)))) {
                Some(Ok(())) => rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap_or_else(|e| format!("\"{e}\"")),
                _ => "\"no window\"".into(),
            };
            let _ = writeln!(stream, "{answer}");
        }
    });
}
