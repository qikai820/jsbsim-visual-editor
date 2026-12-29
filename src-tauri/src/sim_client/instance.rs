//! Shared instance configuration and on-wire validation for board and desktop.
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInitial {
    pub latitude_deg: f64,
    pub longitude_deg: f64,
    pub altitude_m: f64,
    pub roll_deg: f64,
    pub pitch_deg: f64,
    pub yaw_deg: f64,
}
#[derive(Clone, Debug, Deserialize)]
pub struct InstanceNetworkEndpoint {
    pub ip: String,
    pub port: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceNetwork {
    pub input: Option<InstanceNetworkEndpoint>,
    pub sensor: Option<InstanceNetworkEndpoint>,
    pub gps: Option<InstanceNetworkEndpoint>,
    #[serde(default)]
    pub model_ports: bool,
    pub usb_port: Option<u8>,
}
pub const MAX_SIM_INSTANCES: u8 = 32;

pub(crate) fn instance_command_packet(
    id: u8,
    action: u8,
    model: Option<&str>,
    host: Option<&str>,
    port: Option<u16>,
    initial: Option<&InstanceInitial>,
    network: Option<&InstanceNetwork>,
) -> std::io::Result<Vec<u8>> {
    if !(1..=MAX_SIM_INSTANCES).contains(&id) || !(1..=4).contains(&action) {
        return Err(std::io::Error::other("invalid instance or action"));
    }
    let mut packet = vec![b'V', b'C', b'M', b'D', 10, id, action];
    if action == 1 {
        let model = model.ok_or_else(|| std::io::Error::other("model is required"))?;
        if model.is_empty()
            || model.len() >= 64
            || !model
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
        {
            return Err(std::io::Error::other("invalid model name"));
        }
        let host = host.unwrap_or("");
        if !host.is_empty() {
            host.parse::<std::net::Ipv4Addr>()
                .map_err(|_| std::io::Error::other("invalid PX4 IPv4 address"))?;
        }
        if port == Some(0) {
            return Err(std::io::Error::other("invalid PX4 UDP port"));
        }
        let pose = if let Some(initial) = initial {
            let values = [
                initial.latitude_deg,
                initial.longitude_deg,
                initial.altitude_m,
                initial.roll_deg,
                initial.pitch_deg,
                initial.yaw_deg,
            ];
            if !values.iter().all(|value| value.is_finite())
                || initial.latitude_deg.abs() > 90.0
                || initial.longitude_deg.abs() > 180.0
                || !(-1000.0..=100000.0).contains(&initial.altitude_m)
                || [initial.roll_deg, initial.pitch_deg, initial.yaw_deg]
                    .iter()
                    .any(|value| value.abs() > 360.0)
            {
                return Err(std::io::Error::other(
                    "invalid initial position or attitude",
                ));
            }
            Some(values.map(|value| value.to_string()).join(","))
        } else {
            None
        };
        packet.extend_from_slice(model.as_bytes());
        if let Some(network) = network {
            if let Some(minor) = network.usb_port {
                if minor >= 32
                    || network.model_ports
                    || !host.is_empty()
                    || port.is_some()
                    || network.input.is_some()
                    || network.sensor.is_some()
                    || network.gps.is_some()
                {
                    return Err(std::io::Error::other(
                        "invalid fleet USB port or conflicting HIL settings",
                    ));
                }
                packet.extend_from_slice(
                    format!("|||{}|usb:{minor}", pose.unwrap_or_default()).as_bytes(),
                );
                return Ok(packet);
            }
            if network.model_ports {
                if !host.is_empty()
                    || port.is_some()
                    || pose.is_some()
                    || network.input.is_some()
                    || network.sensor.is_some()
                    || network.gps.is_some()
                {
                    return Err(std::io::Error::other(
                        "model defaults cannot include instance overrides",
                    ));
                }
                packet.extend_from_slice(b"||||model-ports");
                return Ok(packet);
            }
            let mut fields = Vec::with_capacity(6);
            let mut any = false;
            for (key, endpoint) in [
                ("input", &network.input),
                ("sensor", &network.sensor),
                ("gps", &network.gps),
            ] {
                if let Some(endpoint) = endpoint {
                    let ip = endpoint.ip.trim();
                    if (!ip.is_empty() || key == "input")
                        && ip.parse::<std::net::Ipv4Addr>().is_err()
                    {
                        return Err(std::io::Error::other(format!("invalid {key} IPv4 address")));
                    }
                    let parsed = endpoint
                        .port
                        .parse::<u16>()
                        .map_err(|_| std::io::Error::other(format!("invalid {key} port")))?;
                    if parsed == 0 {
                        return Err(std::io::Error::other(format!("invalid {key} port")));
                    }
                    fields.push(ip.to_string());
                    fields.push(parsed.to_string());
                    any = true;
                } else {
                    fields.push(String::new());
                    fields.push("0".into());
                }
            }
            if !any {
                return Err(std::io::Error::other("empty network override"));
            }
            packet.extend_from_slice(
                format!(
                    "|{host}|{}|{}|{}",
                    port.map(|value| value.to_string()).unwrap_or_default(),
                    pose.unwrap_or_default(),
                    fields.join(",")
                )
                .as_bytes(),
            );
        } else {
            if !host.is_empty() || port.is_some() {
                packet.push(b'|');
                packet.extend_from_slice(host.as_bytes());
                if let Some(port) = port {
                    packet.push(b'|');
                    packet.extend_from_slice(port.to_string().as_bytes());
                }
            }
            if let Some(pose) = pose {
                if host.is_empty() && port.is_none() {
                    packet.extend_from_slice(b"||");
                } else if port.is_none() {
                    packet.push(b'|');
                }
                packet.push(b'|');
                packet.extend_from_slice(pose.as_bytes());
            }
        }
    }
    Ok(packet)
}

impl InstanceNetwork {
    /// A PC route is complete. Never fill a missing channel from the last
    /// aircraft, the packaged SITL, or a remote board's XML.
    pub(crate) fn local_route(&self) -> Result<String, String> {
        if let Some(n) = self.usb_port {
            if n >= 32
                || self.model_ports
                || self.input.is_some()
                || self.sensor.is_some()
                || self.gps.is_some()
            {
                return Err("USB 端口无效或同时指定了 UDP 配置".into());
            }
            return Ok(format!("USB /dev/ttyACM{n}"));
        }
        let endpoint = |value: &Option<InstanceNetworkEndpoint>, input: bool| {
            let value = value
                .as_ref()
                .ok_or("请完整填写执行器、HIL_SENSOR 和 HIL_GPS 端点")?;
            let ip = value
                .ip
                .trim()
                .parse::<std::net::Ipv4Addr>()
                .map_err(|_| "HIL 地址必须是 IPv4")?;
            let port = value.port.parse::<u16>().map_err(|_| "HIL 端口无效")?;
            if self.model_ports
                || ip.is_multicast()
                || ip.is_broadcast()
                || (!input && ip.is_unspecified())
                || port == 0
                || value.port.len() > 5
                || !value.port.bytes().all(|b| b.is_ascii_digit())
            {
                return Err("无效的 HIL 端点，请检查 IP、端口及接口选择");
            }
            Ok(std::net::SocketAddrV4::new(ip, port))
        };
        let input = endpoint(&self.input, true)?;
        let sensor = endpoint(&self.sensor, false)?;
        let gps = endpoint(&self.gps, false)?;
        if [sensor, gps].iter().any(|dst| {
            dst.port() == input.port()
                && (dst.ip() == input.ip()
                    || (input.ip().is_unspecified() && dst.ip().is_loopback()))
        }) {
            return Err("同机 HIL 输出不能发往模型自身的执行器端口".into());
        }
        Ok(format!("UDP input={input} sensor={sensor} gps={gps}"))
    }
}

/// PC-only variant of VCMD 5/8. Reuse the validated VCMD 10 instance fields
/// without changing the board protocol or dropping script/load diagnostics.
pub(crate) fn desktop_load_packet(
    model: &str,
    script: Option<&str>,
    network: &InstanceNetwork,
    request: u32,
) -> Result<Vec<u8>, String> {
    network.local_route()?;
    let model = model
        .rsplit('/')
        .next()
        .unwrap_or(model)
        .trim_end_matches(".xml");
    let instance = instance_command_packet(1, 1, Some(model), None, None, None, Some(network))
        .map_err(|e| e.to_string())?;
    let mut packet = b"VCMD".to_vec();
    if let Some(script) = script {
        let script = script.rsplit('/').next().unwrap_or(script);
        if script.is_empty()
            || script.len() > 95
            || script.contains("..")
            || !script
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        {
            return Err("无效的脚本名称".into());
        }
        packet.push(8);
        packet.extend_from_slice(script.as_bytes());
        packet.push(b'|');
    } else {
        packet.push(5);
    }
    packet.extend_from_slice(&instance[7..]);
    packet.extend_from_slice(b"\0XD");
    packet.extend_from_slice(&request.to_le_bytes());
    Ok(packet)
}

#[cfg(test)]
mod local_route_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn desktop_packets_keep_script_usb_zero_and_load_id() {
        let usb = serde_json::from_value(json!({"usbPort":0})).unwrap();
        let packet = desktop_load_packet("F210.xml", Some("scripts/F210.xml"), &usb, 123).unwrap();
        assert_eq!(packet, b"VCMD\x08F210.xml|F210||||usb:0\0XD\x7b\0\0\0");
        assert!(desktop_load_packet("F210", Some("x|y"), &usb, 123).is_err());
    }

    #[test]
    fn local_hil_requires_one_complete_route() {
        let input = json!({"ip":"0.0.0.0","port":"17460"});
        let sensor = json!({"ip":"127.0.0.1","port":"17461"});
        let good =
            serde_json::from_value(json!({"input":input,"sensor":sensor,"gps":sensor})).unwrap();
        assert!(desktop_load_packet("F210", None, &good, 1).is_ok());
        for bad in [
            json!({"usbPort":32}),
            json!({"usbPort":0,"input":input}),
            json!({"usbPort":0,"modelPorts":true}),
            json!({"input":input,"sensor":sensor}),
            json!({"input":input,"sensor":sensor,"gps":input}),
            json!({"input":input,"sensor":sensor,"gps":{"ip":"127.0.0.1","port":"17460"}}),
            json!({"input":input,"sensor":sensor,"gps":{"ip":"bad","port":"17462"}}),
            json!({"input":input,"sensor":sensor,"gps":{"ip":"127.0.0.1","port":"0"}}),
        ] {
            let network = serde_json::from_value(bad).unwrap();
            assert!(desktop_load_packet("F210", None, &network, 1).is_err());
        }
    }
}
