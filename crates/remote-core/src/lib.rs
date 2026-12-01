pub mod auth;
pub mod codec;
pub mod protocol;

pub use auth::{
    compute_challenge_proof, compute_salted_hash, constant_time_eq, format_device_id,
    generate_device_id, generate_nonce, generate_numeric_pin, generate_salt, normalize_device_id,
    verify_challenge_proof,
};
pub use codec::{
    decode_packet, encode_audio_frame, encode_file_chunk, encode_json_control, encode_video_chunk,
    split_video_frame, AudioEncoding, AudioFrameHeader, FrameEncoding, Packet, VideoChunkHeader,
    MAX_CHUNK_PAYLOAD,
};
pub use protocol::{
    AuthMode, ControlMessage, DisplaySummary, DriveVolumeInfo, FsEntryInfo, IceServerConfig,
    MouseButtonKind, Platform, QualityPreset, RemoteSystemAction, SignalingMessage,
};

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("invalid device id: expected 9 digits, got '{0}'")]
    InvalidDeviceId(String),
    #[error("invalid binary packet: {0}")]
    InvalidPacket(&'static str),
    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
}
