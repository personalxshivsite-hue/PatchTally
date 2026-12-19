//! Bounded synchronous execution. Commands come only from explicit live modes.
use command_group::CommandGroup;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
const LIMIT: u64 = 4 * 1024 * 1024;

pub fn run(cmd: &mut Command, input: &[u8], timeout_secs: u64) -> Result<(i32, Vec<u8>), String> {
    #[cfg(windows)]
    if matches!(
        std::path::Path::new(cmd.get_program())
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("bat" | "cmd")
    ) {
        return Err("Windows batch files are not supported".into());
    }
    let start = Instant::now();
    let mut group = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .group_spawn()
        .map_err(|_| "could not start executable")?;
    let mut stdin = group.inner().stdin.take().unwrap();
    let stdout = group.inner().stdout.take().unwrap();
    let data = input.to_vec();
    thread::spawn(move || {
        let _ = stdin.write_all(&data);
    });
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut buf = Vec::new();
        let res = stdout.take(LIMIT + 1).read_to_end(&mut buf).map(|_| buf);
        let _ = tx.send(res);
    });
    let mut output = None;
    let mut status = None;
    let error = loop {
        if output.is_none() {
            match rx.try_recv() {
                Ok(Ok(bytes)) if bytes.len() as u64 <= LIMIT => output = Some(bytes),
                Ok(Ok(_)) => break "output exceeds 4 MiB",
                Err(mpsc::TryRecvError::Empty) => (),
                _ => break "could not read process output",
            }
        }
        if status.is_none() {
            match group.inner().try_wait() {
                Ok(s) => status = s,
                Err(_) => break "could not monitor process",
            }
        }
        if let (Some(exit), Some(_)) = (status, &output) {
            return Ok((exit.code().unwrap_or(-1), output.take().unwrap()));
        }
        if start.elapsed() >= Duration::from_secs(timeout_secs) {
            break "process timed out";
        }
        thread::sleep(Duration::from_millis(3));
    };
    let _ = group.kill();
    let _ = group.inner().kill();
    let _ = group.inner().wait();
    Err(error.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn controlled_child() {
        match std::env::var("PATCHTALLY_PROCESS_TEST").as_deref() {
            Ok("sleep") => thread::sleep(Duration::from_secs(30)),
            Ok("large") => {
                let _ = std::io::stdout().write_all(&vec![b'x'; LIMIT as usize + 1]);
            }
            _ => (),
        }
    }
    #[test]
    fn output_and_time_limits() {
        for (mode, limit, expected) in [
            ("large", 20, "output exceeds 4 MiB"),
            ("sleep", 1, "process timed out"),
        ] {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args(["--exact", "process::tests::controlled_child", "--nocapture"])
                .env("PATCHTALLY_PROCESS_TEST", mode);
            assert_eq!(run(&mut command, b"", limit).unwrap_err(), expected);
        }
    }
}
