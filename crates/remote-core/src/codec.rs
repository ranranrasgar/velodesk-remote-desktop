use crate::CoreError;

/// Safe chunk size across WebRTC SCTP DataChannels & TURN (16 KiB avoids SCTP fragmentation drops).
pub const MAX_CHUNK_PAYLOAD: usize = 16 * 1024;

const MAGIC_VIDEO_CHUNK: u8 = 0x01;
const MAGIC_FILE_CHUNK: u8 = 0x02;
const MAGIC_JSON_CONTROL: u8 = 0x03;
const MAGIC_AUDIO_FRAME: u8 = 0x04;

const VIDEO_HEADER_LEN: usize = 19;
const FILE_HEADER_LEN: usize = 25;
const AUDIO_HEADER_LEN: usize = 11;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum AudioEncoding {
    Pcm16 = 0,
}

impl TryFrom<u8> for AudioEncoding {
    type Error = CoreError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Pcm16),
            _ => Err(CoreError::InvalidPacket("unknown audio encoding")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioFrameHeader {
    pub seq: u32,
    pub sample_rate: u32,
    pub channels: u8,
    pub encoding: AudioEncoding,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameEncoding {
    Jpeg = 0,
    JpegTile = 1,
    RawRgba = 2,
}

impl TryFrom<u8> for FrameEncoding {
    type Error = CoreError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Jpeg),
            1 => Ok(Self::JpegTile),
            2 => Ok(Self::RawRgba),
            _ => Err(CoreError::InvalidPacket("unknown frame encoding")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoChunkHeader {
    pub frame_id: u32,
    pub chunk_idx: u16,
    pub total_chunks: u16,
    pub monitor_idx: u8,
    pub encoding: FrameEncoding,
    pub width: u16,
    pub height: u16,
    pub x: u16,
    pub y: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Packet<'a> {
    VideoChunk {
        header: VideoChunkHeader,
        payload: &'a [u8],
    },
    FileChunk {
        file_id: [u8; 16],
        offset: u64,
        payload: &'a [u8],
    },
    JsonControl(&'a [u8]),
    AudioFrame {
        header: AudioFrameHeader,
        payload: &'a [u8],
    },
}

pub fn encode_video_chunk(header: &VideoChunkHeader, payload: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(VIDEO_HEADER_LEN + payload.len());
    buf.push(MAGIC_VIDEO_CHUNK);
    buf.extend_from_slice(&header.frame_id.to_be_bytes());
    buf.extend_from_slice(&header.chunk_idx.to_be_bytes());
    buf.extend_from_slice(&header.total_chunks.to_be_bytes());
    buf.push(header.monitor_idx);
    buf.push(header.encoding as u8);
    buf.extend_from_slice(&header.width.to_be_bytes());
    buf.extend_from_slice(&header.height.to_be_bytes());
    buf.extend_from_slice(&header.x.to_be_bytes());
    buf.extend_from_slice(&header.y.to_be_bytes());
    buf.extend_from_slice(payload);
    buf
}

/// Split an encoded frame buffer into MTU-friendly DataChannel chunks.
pub fn split_video_frame(
    frame_id: u32,
    monitor_idx: u8,
    encoding: FrameEncoding,
    width: u16,
    height: u16,
    x: u16,
    y: u16,
    frame_bytes: &[u8],
    max_chunk_payload: usize,
) -> Vec<Vec<u8>> {
    let chunk_size = max_chunk_payload.max(1024);
    let total_chunks = frame_bytes.len().div_ceil(chunk_size).max(1) as u16;
    if frame_bytes.is_empty() {
        let header = VideoChunkHeader {
            frame_id,
            chunk_idx: 0,
            total_chunks: 1,
            monitor_idx,
            encoding,
            width,
            height,
            x,
            y,
        };
        return vec![encode_video_chunk(&header, &[])];
    }

    frame_bytes
        .chunks(chunk_size)
        .enumerate()
        .map(|(idx, slice)| {
            let header = VideoChunkHeader {
                frame_id,
                chunk_idx: idx as u16,
                total_chunks,
                monitor_idx,
                encoding,
                width,
                height,
                x,
                y,
            };
            encode_video_chunk(&header, slice)
        })
        .collect()
}

pub fn encode_file_chunk(file_id: &[u8; 16], offset: u64, payload: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(FILE_HEADER_LEN + payload.len());
    buf.push(MAGIC_FILE_CHUNK);
    buf.extend_from_slice(file_id);
    buf.extend_from_slice(&offset.to_be_bytes());
    buf.extend_from_slice(payload);
    buf
}

pub fn encode_json_control(json_bytes: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(1 + json_bytes.len());
    buf.push(MAGIC_JSON_CONTROL);
    buf.extend_from_slice(json_bytes);
    buf
}

pub fn encode_audio_frame(header: &AudioFrameHeader, payload: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(AUDIO_HEADER_LEN + payload.len());
    buf.push(MAGIC_AUDIO_FRAME);
    buf.extend_from_slice(&header.seq.to_be_bytes());
    buf.extend_from_slice(&header.sample_rate.to_be_bytes());
    buf.push(header.channels);
    buf.push(header.encoding as u8);
    buf.extend_from_slice(payload);
    buf
}

pub fn decode_packet(data: &[u8]) -> Result<Packet<'_>, CoreError> {
    let (&magic, rest) = data
        .split_first()
        .ok_or(CoreError::InvalidPacket("empty packet"))?;
    match magic {
        MAGIC_VIDEO_CHUNK => {
            if data.len() < VIDEO_HEADER_LEN {
                return Err(CoreError::InvalidPacket("truncated video chunk header"));
            }
            let header = VideoChunkHeader {
                frame_id: u32::from_be_bytes(data[1..5].try_into().unwrap()),
                chunk_idx: u16::from_be_bytes(data[5..7].try_into().unwrap()),
                total_chunks: u16::from_be_bytes(data[7..9].try_into().unwrap()),
                monitor_idx: data[9],
                encoding: FrameEncoding::try_from(data[10])?,
                width: u16::from_be_bytes(data[11..13].try_into().unwrap()),
                height: u16::from_be_bytes(data[13..15].try_into().unwrap()),
                x: u16::from_be_bytes(data[15..17].try_into().unwrap()),
                y: u16::from_be_bytes(data[17..19].try_into().unwrap()),
            };
            Ok(Packet::VideoChunk {
                header,
                payload: &data[VIDEO_HEADER_LEN..],
            })
        }
        MAGIC_FILE_CHUNK => {
            if data.len() < FILE_HEADER_LEN {
                return Err(CoreError::InvalidPacket("truncated file chunk header"));
            }
            let file_id: [u8; 16] = data[1..17].try_into().unwrap();
            let offset = u64::from_be_bytes(data[17..25].try_into().unwrap());
            Ok(Packet::FileChunk {
                file_id,
                offset,
                payload: &data[FILE_HEADER_LEN..],
            })
        }
        MAGIC_JSON_CONTROL => Ok(Packet::JsonControl(rest)),
        MAGIC_AUDIO_FRAME => {
            if data.len() < AUDIO_HEADER_LEN {
                return Err(CoreError::InvalidPacket("truncated audio frame header"));
            }
            let header = AudioFrameHeader {
                seq: u32::from_be_bytes(data[1..5].try_into().unwrap()),
                sample_rate: u32::from_be_bytes(data[5..9].try_into().unwrap()),
                channels: data[9],
                encoding: AudioEncoding::try_from(data[10])?,
            };
            Ok(Packet::AudioFrame {
                header,
                payload: &data[AUDIO_HEADER_LEN..],
            })
        }
        _ => Err(CoreError::InvalidPacket("unknown packet magic byte")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_chunk_split_and_decode_roundtrip() {
        let payload = vec![42u8; 70_000];
        let chunks = split_video_frame(
            77,
            1,
            FrameEncoding::Jpeg,
            1920,
            1080,
            0,
            0,
            &payload,
            MAX_CHUNK_PAYLOAD,
        );
        let expected_chunks = payload.len().div_ceil(MAX_CHUNK_PAYLOAD);
        assert_eq!(chunks.len(), expected_chunks);

        let mut reassembled = Vec::new();
        for (i, chunk) in chunks.iter().enumerate() {
            match decode_packet(chunk).unwrap() {
                Packet::VideoChunk { header, payload } => {
                    assert_eq!(header.frame_id, 77);
                    assert_eq!(header.chunk_idx, i as u16);
                    assert_eq!(header.total_chunks, expected_chunks as u16);
                    assert_eq!(header.monitor_idx, 1);
                    assert_eq!(header.encoding, FrameEncoding::Jpeg);
                    assert_eq!(header.width, 1920);
                    assert_eq!(header.height, 1080);
                    reassembled.extend_from_slice(payload);
                }
                _ => panic!("expected VideoChunk"),
            }
        }
        assert_eq!(reassembled, payload);
    }

    #[test]
    fn file_and_json_packets_roundtrip() {
        let file_id = [9u8; 16];
        let pkt = encode_file_chunk(&file_id, 4096, b"hello-file");
        match decode_packet(&pkt).unwrap() {
            Packet::FileChunk {
                file_id: fid,
                offset,
                payload,
            } => {
                assert_eq!(fid, file_id);
                assert_eq!(offset, 4096);
                assert_eq!(payload, b"hello-file");
            }
            _ => panic!("expected FileChunk"),
        }

        let ctrl = encode_json_control(br#"{"type":"release_all_keys"}"#);
        match decode_packet(&ctrl).unwrap() {
            Packet::JsonControl(bytes) => assert_eq!(bytes, br#"{"type":"release_all_keys"}"#),
            _ => panic!("expected JsonControl"),
        }

        let audio_hdr = AudioFrameHeader {
            seq: 12,
            sample_rate: 48_000,
            channels: 2,
            encoding: AudioEncoding::Pcm16,
        };
        let audio_pkt = encode_audio_frame(&audio_hdr, &[1, 2, 3, 4]);
        match decode_packet(&audio_pkt).unwrap() {
            Packet::AudioFrame { header, payload } => {
                assert_eq!(header, audio_hdr);
                assert_eq!(payload, &[1, 2, 3, 4]);
            }
            _ => panic!("expected AudioFrame"),
        }
    }
}
