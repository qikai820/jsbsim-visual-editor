//! Reply to the task computer using the latest pose from the native UDP receiver.

use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const BOARD_PORT: u16 = 5802;
const RELAY_PORT: u16 = 45867;
const MAX_AGE: Duration = Duration::from_millis(220);
const NONCE_END: usize = 20;
const TAG_SIZE: usize = 32;
const REPLY_BODY_SIZE: usize = NONCE_END + 8 + 32 + 6 * 8;

type Authentication = Hmac<Sha256>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    board: Ipv4Addr,
    bind: Ipv4Addr,
    task: Ipv4Addr,
}

struct Pose {
    capture_us: u64,
    scene: [u8; 32],
    coordinates: [f64; 5],
    received: Instant,
}

impl Pose {
    fn from_frame(frame: &Value, received: Instant) -> Option<Self> {
        let scene = frame.get("scene")?;
        if frame["model"] != "F210" || frame["state"] != "running" || scene["lidar"] != "ready" {
            return None;
        }
        let id = scene["id"].as_str()?;
        let bundle = scene["bundle"].as_str()?;
        if !id.is_ascii() || !bundle.is_ascii() {
            return None;
        }
        let revision = scene["revision"].as_u64()?;
        let scene_key = serde_json::to_vec(&(id, bundle, revision)).ok()?;
        let coordinates = [
            frame["latitude_deg"].as_f64()?,
            frame["longitude_deg"].as_f64()?,
            frame["altitude_m"].as_f64()?,
            frame["roll_deg"].as_f64()?,
            frame["pitch_deg"].as_f64()?,
        ];
        if !coordinates.iter().all(|value| value.is_finite())
            || coordinates[0].abs() > 90.
            || coordinates[1].abs() > 180.
        {
            return None;
        }
        Some(Self {
            capture_us: frame["capture_monotonic_us"].as_u64()?,
            scene: Sha256::digest(scene_key).into(),
            coordinates,
            received,
        })
    }
}

pub(super) struct PoseRelay {
    board: SocketAddr,
    latest: Arc<Mutex<Option<Pose>>>,
}

impl PoseRelay {
    pub(super) fn start(config_path: &Path) -> io::Result<Option<Self>> {
        let bytes = match fs::read(config_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let config: Config = serde_json::from_slice(&bytes)?;
        let key: [u8; 32] = fs::read(config_path.with_extension("key"))?
            .try_into()
            .map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "CBF relay key must be 32 bytes")
            })?;
        let socket = UdpSocket::bind(SocketAddrV4::new(config.bind, RELAY_PORT))?;
        let latest = Arc::new(Mutex::new(None));
        let poses = Arc::clone(&latest);
        let authentication = Authentication::new_from_slice(&key).expect("valid HMAC key");
        std::thread::Builder::new()
            .name("cbf-pose-relay".into())
            .spawn(move || {
                let mut packet = [0u8; 512];
                loop {
                    let (size, peer) = match socket.recv_from(&mut packet) {
                        Ok(received) => received,
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(error) => {
                            eprintln!("CBF pose relay stopped: {error}");
                            break;
                        }
                    };
                    if peer.ip() != config.task {
                        continue;
                    }
                    let reply = poses.lock().unwrap().as_ref().and_then(|pose| {
                        reply_to(&packet[..size], pose, &authentication, Instant::now())
                    });
                    if let Some(reply) = reply {
                        let _ = socket.send_to(&reply, peer);
                    }
                }
            })?;
        eprintln!("CBF pose relay listening on {}:{RELAY_PORT}", config.bind);
        Ok(Some(Self {
            board: SocketAddrV4::new(config.board, BOARD_PORT).into(),
            latest,
        }))
    }

    pub(super) fn ingest(&self, peer: SocketAddr, frame: &Value, received: Instant) {
        if peer != self.board || frame["instance_id"] != "03" || frame.get("model").is_none() {
            return;
        }
        let next = Pose::from_frame(frame, received);
        let mut latest = self.latest.lock().unwrap();
        if let (Some(previous), Some(next)) = (latest.as_ref(), next.as_ref()) {
            // Repeated and out-of-order frames must not renew the deadline.
            let duplicate = next.capture_us == previous.capture_us;
            let out_of_order = next.capture_us < previous.capture_us
                && received.saturating_duration_since(previous.received) < Duration::from_secs(1);
            if duplicate || out_of_order {
                return;
            }
        }
        *latest = next;
    }
}

fn reply_to(
    request: &[u8],
    pose: &Pose,
    authentication: &Authentication,
    now: Instant,
) -> Option<[u8; REPLY_BODY_SIZE + TAG_SIZE]> {
    let age = now.checked_duration_since(pose.received)?;
    if age > MAX_AGE || request.len() != NONCE_END + TAG_SIZE || !request.starts_with(b"CVQ1") {
        return None;
    }
    let mut verifier = authentication.clone();
    verifier.update(&request[..NONCE_END]);
    verifier.verify_slice(&request[NONCE_END..]).ok()?;

    let mut reply = [0u8; REPLY_BODY_SIZE + TAG_SIZE];
    reply[..4].copy_from_slice(b"CVP1");
    reply[4..NONCE_END].copy_from_slice(&request[4..NONCE_END]);
    reply[NONCE_END..NONCE_END + 8].copy_from_slice(&pose.capture_us.to_be_bytes());
    reply[NONCE_END + 8..NONCE_END + 40].copy_from_slice(&pose.scene);
    for (destination, value) in reply[NONCE_END + 40..REPLY_BODY_SIZE]
        .chunks_exact_mut(8)
        .zip(pose.coordinates.into_iter().chain([age.as_secs_f64()]))
    {
        destination.copy_from_slice(&value.to_be_bytes());
    }
    let mut signer = authentication.clone();
    signer.update(&reply[..REPLY_BODY_SIZE]);
    reply[REPLY_BODY_SIZE..].copy_from_slice(&signer.finalize().into_bytes());
    Some(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reply_matches_task_protocol_and_expires_after_220_ms() {
        let now = Instant::now();
        let pose = Pose::from_frame(
            &json!({
                "instance_id": "03", "model": "F210", "state": "running",
                "scene": {"id": "warehouse", "bundle": "546f92ec898cb5bef9ac1304",
                          "revision": 1791334892, "lidar": "ready"},
                "capture_monotonic_us": 123, "latitude_deg": 34.0, "longitude_deg": 108.0,
                "altitude_m": 580.0, "roll_deg": 1.0, "pitch_deg": -2.0
            }),
            now,
        )
        .unwrap();
        let auth = Authentication::new_from_slice(&[7; 32]).unwrap();
        let mut request = [0; NONCE_END + TAG_SIZE];
        request[..4].copy_from_slice(b"CVQ1");
        request[4..NONCE_END].fill(3);
        let mut signer = auth.clone();
        signer.update(&request[..NONCE_END]);
        request[NONCE_END..].copy_from_slice(&signer.finalize().into_bytes());

        let reply = reply_to(&request, &pose, &auth, now + MAX_AGE).unwrap();
        assert_eq!(&reply[..4], b"CVP1");
        assert_eq!(&reply[4..20], &request[4..20]);
        assert_eq!(&reply[20..28], &123_u64.to_be_bytes());
        assert_eq!(&reply[60..68], &34_f64.to_be_bytes());
        assert_eq!(&reply[100..108], &0.22_f64.to_be_bytes());
        let mut verifier = auth.clone();
        verifier.update(&reply[..108]);
        verifier.verify_slice(&reply[108..]).unwrap();

        assert!(reply_to(
            &request,
            &pose,
            &auth,
            now + MAX_AGE + Duration::from_millis(1)
        )
        .is_none());
        request[4] ^= 1;
        assert!(reply_to(&request, &pose, &auth, now).is_none());
    }

    #[test]
    fn invalid_scene_clears_pose_and_duplicate_does_not_extend_deadline() {
        let now = Instant::now();
        let board = "192.0.2.1:5802".parse().unwrap();
        let relay = PoseRelay {
            board,
            latest: Arc::new(Mutex::new(None)),
        };
        let mut frame = json!({
            "instance_id": "03", "model": "F210", "state": "running",
            "scene": {"id": "warehouse", "bundle": "546f92ec898cb5bef9ac1304",
                      "revision": 1791334892, "lidar": "ready"},
            "capture_monotonic_us": 123, "latitude_deg": 34.0, "longitude_deg": 108.0,
            "altitude_m": 580.0, "roll_deg": 0.0, "pitch_deg": 0.0
        });
        relay.ingest(board, &frame, now);
        relay.ingest(board, &frame, now + Duration::from_secs(2));
        assert_eq!(relay.latest.lock().unwrap().as_ref().unwrap().received, now);
        frame["scene"]["lidar"] = json!("disabled");
        relay.ingest(board, &frame, now + Duration::from_secs(2));
        assert!(relay.latest.lock().unwrap().is_none());
    }
}
