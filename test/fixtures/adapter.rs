// Test-only CLI stand-in. The harness copies this executable under each
// adapter's command name and writes its fixed response next to the copy.
#![forbid(unsafe_code)]
use std::{env, fs, io};

fn main() -> io::Result<()> {
    io::copy(&mut io::stdin().lock(), &mut io::sink())?;
    let response = env::current_exe()?.with_extension("txt");
    print!("{}", fs::read_to_string(response)?);
    Ok(())
}
