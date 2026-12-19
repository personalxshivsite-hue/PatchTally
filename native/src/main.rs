#![forbid(unsafe_code)]
mod inspect;

use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufReader, Read, Write};
use std::process::ExitCode;

fn run() -> Result<(), &'static str> {
    let mut args = env::args_os().skip(1);
    let action = args.next().ok_or("expected inspect FILE")?;
    if action == "--version" {
        println!("patchtally-native {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if action == "--help" {
        println!("Usage: patchtally-native inspect FILE\nRead a single local Codex JSONL rollout and print aggregate JSON.");
        return Ok(());
    }
    let path = args.next().ok_or("expected inspect FILE")?;
    if action != "inspect" || args.next().is_some() {
        return Err("expected inspect FILE");
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK);
    }
    let file = opts.open(path).map_err(|_| "could not open input")?;
    let metadata = || file.metadata().map_err(|_| "stat failed");
    let before = metadata()?;
    if !before.is_file() {
        return Err("expected regular file");
    }
    let mut input = (&file).take(before.len().saturating_add(1));
    let result = inspect::inspect(BufReader::with_capacity(128 * 1024, &mut input))?;
    if input.limit() != 1 {
        return Err("input changed during read");
    }
    let after = metadata()?;
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("input changed during read");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.ctime() != after.ctime() || before.ctime_nsec() != after.ctime_nsec() {
            return Err("input changed during read");
        }
    }
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{result}").map_err(|_| "write failed")
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("PatchTally: {message}");
            ExitCode::from(2)
        }
    }
}
