use crate::CoreError;
use hmac::{Hmac, Mac};
use rand::Rng;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

/// Strip formatting characters (spaces, hyphens) and validate a 9-digit device ID.
pub fn normalize_device_id(raw: &str) -> Result<String, CoreError> {
    let digits: String = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    if digits.len() != 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(CoreError::InvalidDeviceId(raw.to_string()));
    }
    Ok(digits)
}

/// Format a 9-digit device ID into "123 456 789" for display.
pub fn format_device_id(id: &str) -> String {
    match normalize_device_id(id) {
        Ok(digits) => format!("{} {} {}", &digits[0..3], &digits[3..6], &digits[6..9]),
        Err(_) => id.to_string(),
    }
}

/// Generate a random 9-digit device ID (first digit 1-9).
pub fn generate_device_id() -> String {
    let mut rng = rand::thread_rng();
    let num: u32 = rng.gen_range(100_000_000..=999_999_999);
    num.to_string()
}

/// Generate a random numeric PIN of the given length (e.g. 6 digits).
pub fn generate_numeric_pin(len: usize) -> String {
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| char::from(b'0' + rng.gen_range(0..10)))
        .collect()
}

/// Generate a 16-byte random hex salt.
pub fn generate_salt() -> String {
    let bytes: [u8; 16] = rand::thread_rng().gen();
    hex::encode(bytes)
}

/// Generate a 24-byte random hex challenge nonce.
pub fn generate_nonce() -> String {
    let bytes: [u8; 24] = rand::thread_rng().gen();
    hex::encode(bytes)
}

/// Compute an iterative salted SHA-256 hash (`10_000` rounds) for PIN/password verification.
/// Both host and viewer can derive the identical salted hash from `(secret, salt)` so
/// raw secrets never need to cross the signaling channel during challenge-response.
pub fn compute_salted_hash(secret: &str, salt: &str) -> String {
    let mut current = Sha256::digest(format!("{salt}:{secret}").as_bytes());
    for _ in 0..10_000 {
        let mut hasher = Sha256::new();
        hasher.update(current);
        hasher.update(salt.as_bytes());
        current = hasher.finalize();
    }
    hex::encode(current)
}

/// Compute `HMAC-SHA256(key = salted_hash, msg = "{session_id}:{nonce}")`.
pub fn compute_challenge_proof(salted_hash: &str, session_id: &str, nonce: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(salted_hash.as_bytes())
        .expect("HMAC accepts keys of any length");
    mac.update(session_id.as_bytes());
    mac.update(b":");
    mac.update(nonce.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Verify a challenge proof in constant time.
pub fn verify_challenge_proof(
    expected_salted_hash: &str,
    session_id: &str,
    nonce: &str,
    provided_proof: &str,
) -> bool {
    let expected = compute_challenge_proof(expected_salted_hash, session_id, nonce);
    constant_time_eq(expected.as_bytes(), provided_proof.as_bytes())
}

/// Constant-time byte slice comparison to prevent timing side-channels.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_id_normalize_and_format() {
        assert_eq!(normalize_device_id("123 456 789").unwrap(), "123456789");
        assert_eq!(normalize_device_id("123-456-789").unwrap(), "123456789");
        assert_eq!(format_device_id("123456789"), "123 456 789");
        assert!(normalize_device_id("12345").is_err());
        assert!(normalize_device_id("12345678a").is_err());
    }

    #[test]
    fn challenge_response_roundtrip() {
        let salt = generate_salt();
        let nonce = generate_nonce();
        let hash = compute_salted_hash("984210", &salt);
        let proof = compute_challenge_proof(&hash, "sess-1", &nonce);

        assert!(verify_challenge_proof(&hash, "sess-1", &nonce, &proof));
        assert!(!verify_challenge_proof(&hash, "sess-2", &nonce, &proof));

        let wrong_hash = compute_salted_hash("000000", &salt);
        assert!(!verify_challenge_proof(&wrong_hash, "sess-1", &nonce, &proof));
    }
}
