use serde::{
    de::{self, MapAccess, SeqAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::{Map, Value};
use std::{
    fmt,
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::Path,
};

// serde_json::Value alone would silently retain only the last duplicate key.
struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Unique;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_bool<E>(self, v: bool) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_f64<E>(self, v: f64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_str<E>(self, v: &str) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut seq = vec![];
                while let Some(Unique(v)) = a.next_element()? {
                    seq.push(v)
                }
                Ok(Unique(Value::Array(seq)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut map = Map::new();
                while let Some(k) = a.next_key::<String>()? {
                    if map.contains_key(&k) {
                        return Err(de::Error::custom("duplicate field"));
                    }
                    map.insert(k, a.next_value::<Unique>()?.0);
                }
                Ok(Unique(Value::Object(map)))
            }
        }
        d.deserialize_any(V)
    }
}
pub fn json(raw: &[u8]) -> Result<Value, String> {
    serde_json::from_slice::<Unique>(raw.strip_prefix(&[239, 187, 191]).unwrap_or(raw))
        .map(|x| x.0)
        .map_err(|_| "Invalid JSON or duplicate field".into())
}
pub fn read_artifact(path: &Path) -> Result<Vec<u8>, String> {
    read(path, 1024 * 1024, true)
}
pub fn read(path: &Path, limit: u64, artifact: bool) -> Result<Vec<u8>, String> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    if artifact && !path.symlink_metadata().is_ok_and(|s| s.is_file()) {
        return Err("Expected regular artifact".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | if artifact { libc::O_NOFOLLOW } else { 0 });
    }
    let file = opts.open(path).map_err(|_| "Cannot open input")?;
    let stat = file.metadata().map_err(|_| "Cannot read metadata")?;
    if !stat.is_file() || stat.len() > limit {
        return Err("Expected regular file within size limit".into());
    }
    let mut buf = vec![];
    (&file)
        .take(stat.len() + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "Cannot read input")?;
    let end = file.metadata().map_err(|_| "Cannot read metadata")?;
    if buf.len() as u64 != stat.len()
        || end.len() != stat.len()
        || end.modified().ok() != stat.modified().ok()
    {
        return Err("Input changed during read".into());
    }
    Ok(buf)
}
pub fn input(path: &str) -> Result<Value, String> {
    json(&read(Path::new(path), 64 * 1024 * 1024, false)?)
}
/// Refuse existing run directories on every platform, including empty ones.
pub fn new_run_dir(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    let result = {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(path)
    };
    #[cfg(not(unix))]
    let result = std::fs::create_dir(path);
    result.map_err(|_| "Expected a new output directory".to_string())
}
pub fn create(path: &Path) -> Result<File, String> {
    let mut opts = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| "Cannot create output. Choose an unused writable path".into())
}
pub fn save(path: &Path, data: &str) -> Result<(), String> {
    write(&mut create(path)?, data)
}
pub fn write(file: &mut File, data: &str) -> Result<(), String> {
    writeln!(file, "{data}")
        .and_then(|_| file.sync_all())
        .map_err(|_| "Cannot write output".into())
}
pub fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).expect("serializable JSON")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_keys() {
        assert!(json(br#"{"a":[{"id":1,"\u0069d":2}]}"#).is_err());
    }
}
