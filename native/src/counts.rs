//! Exact integer accounting, including counters shared with JSON clients.
pub const MAX_SAFE: u64 = (1 << 53) - 1;

pub const fn safe_add(a: u64, b: u64) -> Option<u64> {
    match a.checked_add(b) {
        Some(sum) if sum <= MAX_SAFE => Some(sum),
        _ => None,
    }
}

pub const fn fresh_input(input: u64, cached: u64) -> Option<u64> {
    input.checked_sub(cached)
}
