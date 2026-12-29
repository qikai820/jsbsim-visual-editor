//! Linux host counters for the PC simulator. Hardware sensor reads can block,
//! so keep them off the UI, telemetry receiver and dynamics threads.
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::sync::watch;

const SAMPLE_PERIOD: Duration = Duration::from_millis(500);
const MAX_AGE: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy)]
struct CpuTicks {
    total: u64,
    idle: u64,
}

fn cpu_ticks(stat: &str) -> BTreeMap<usize, CpuTicks> {
    stat.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let id = fields.next()?.strip_prefix("cpu")?.parse().ok()?;
            // guest and guest_nice are already included in user and nice.
            let ticks = fields
                .take(8)
                .map(str::parse::<u64>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            let idle = ticks.get(3)? + ticks.get(4).copied().unwrap_or(0);
            Some((
                id,
                CpuTicks {
                    total: ticks.iter().sum(),
                    idle,
                },
            ))
        })
        .collect()
}

fn core_loads(
    previous: &BTreeMap<usize, CpuTicks>,
    current: &BTreeMap<usize, CpuTicks>,
) -> Option<Vec<f64>> {
    // Preserve CPU numbering if a logical processor goes offline.
    let mut values = vec![0.; current.last_key_value()?.0 + 1];
    for (&id, now) in current {
        let old = previous.get(&id)?;
        let total = now.total.checked_sub(old.total)?;
        if total == 0 {
            return None;
        }
        let idle = now.idle.saturating_sub(old.idle);
        values[id] = 100. * total.saturating_sub(idle) as f64 / total as f64;
    }
    Some(values)
}

fn memory_usage(meminfo: &str) -> Option<Value> {
    let kib = |key: &str| {
        meminfo
            .lines()
            .find_map(|line| line.strip_prefix(key))?
            .split_whitespace()
            .next()?
            .parse::<u64>()
            .ok()?
            .checked_mul(1024)
    };
    let total = kib("MemTotal:")?;
    let available = kib("MemAvailable:")?;
    let used = total.checked_sub(available)?;
    if total == 0 {
        return None;
    }
    Some(
        json!({"total": total, "used": used, "free": available, "percent": 100. * used as f64 / total as f64}),
    )
}

fn temperature(path: &Path, range: std::ops::RangeInclusive<i32>) -> Option<i32> {
    let reading = fs::read_to_string(path).ok()?.trim().parse().ok()?;
    range.contains(&reading).then_some(reading)
}

fn temperatures(sys_class: &Path) -> Value {
    let mut cpu = None;
    let mut ssd = None;
    let directories = |name| {
        fs::read_dir(sys_class.join(name))
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
    };
    for device in directories("hwmon") {
        let Ok(name) = fs::read_to_string(device.join("name")) else {
            continue;
        };
        let input = device.join("temp1_input");
        match name.trim() {
            // Package temperature (Intel) or CPU control temperature (AMD).
            "coretemp" | "k10temp" | "zenpower" => {
                cpu = cpu.max(temperature(&input, -40000..=125000))
            }
            // temp1 is the composite reading. Show the hottest NVMe drive.
            "nvme" => ssd = ssd.max(temperature(&input, -100150..=199850)),
            _ => (),
        }
    }
    if cpu.is_none() {
        for zone in directories("thermal") {
            if !zone
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("thermal_zone"))
            {
                continue;
            }
            let Ok(kind) = fs::read_to_string(zone.join("type")) else {
                continue;
            };
            if matches!(kind.trim(), "x86_pkg_temp" | "cpu-thermal" | "cpu_thermal") {
                cpu = cpu.max(temperature(&zone.join("temp"), -40000..=125000));
            }
        }
    }
    let degrees = |v: i32| v as f64 / 1000.;
    json!({"cpuC":cpu.map(degrees), "ssdC":ssd.map(degrees)})
}

struct Sample {
    at: Instant,
    cores: Option<Vec<f64>>,
    memory: Option<Value>,
    temperatures: Value,
}

pub(super) struct Monitor(watch::Receiver<Option<Sample>>);

impl Monitor {
    pub(super) fn start() -> Self {
        let (tx, rx) = watch::channel(None);
        let result = std::thread::Builder::new()
            .name("local-sim-health".into())
            .spawn(move || {
                let mut previous = BTreeMap::new();
                while !tx.is_closed() {
                    let at = Instant::now();
                    let ticks = cpu_ticks(&fs::read_to_string("/proc/stat").unwrap_or_default());
                    let sample = Sample {
                        at,
                        cores: core_loads(&previous, &ticks),
                        memory: fs::read_to_string("/proc/meminfo")
                            .ok()
                            .and_then(|text| memory_usage(&text)),
                        temperatures: temperatures(Path::new("/sys/class")),
                    };
                    previous = ticks;
                    if tx.send(Some(sample)).is_err() {
                        break;
                    }
                    std::thread::sleep(SAMPLE_PERIOD);
                }
            });
        if let Err(error) = result {
            eprintln!("Local health monitor unavailable: {error}");
        }
        Self(rx)
    }

    pub(super) fn enrich(&self, packet: &mut Value) {
        if packet["kind"] != "task_top" || !packet["task_top"]["fdm_run_ms"].is_number() {
            return;
        }
        let latest = self.0.borrow();
        let sample = latest.as_ref().filter(|s| s.at.elapsed() <= MAX_AGE);
        let top = &mut packet["task_top"];
        top["cpu_cores"] = json!(sample.and_then(|s| s.cores.as_ref()));
        top["memory"] = sample.and_then(|s| s.memory.clone()).unwrap_or(Value::Null);
        top["temperatures"] = sample
            .map(|s| s.temperatures.clone())
            .unwrap_or(Value::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proc_deltas_exclude_guest_and_iowait_and_memory_counts_reclaimable_cache() {
        let first = cpu_ticks("cpu 12 1 2 3\ncpu0 8 0 2 30 2 0 0 0 4 0\ncpu1 0 0 0 40");
        let second = cpu_ticks("cpu0 10 0 3 35 4 0 0 0 6 0\ncpu1 8 0 2 40");
        assert_eq!(core_loads(&first, &second), Some(vec![30., 100.]));
        assert!(core_loads(&second, &first).is_none());
        assert!(core_loads(&second, &second).is_none());
        assert_eq!(
            memory_usage("MemTotal: 100 kB\nMemFree: 10 kB\nMemAvailable: 40 kB"),
            Some(json!({"total":102400, "free":40960, "used":61440, "percent":60.0}))
        );
        assert!(memory_usage("MemTotal: 200 kB").is_none());
    }

    #[test]
    fn temperatures_ignore_unrelated_devices_and_clear_failed_readings() {
        let root = tempfile::tempdir().unwrap();
        for (id, name, value) in [
            (0, "coretemp", 62000),
            (1, "nvme", 41850),
            (2, "nvme", 43500),
            (3, "iwlwifi_1", 89000),
        ] {
            let device = root.path().join(format!("hwmon/hwmon{id}"));
            fs::create_dir_all(&device).unwrap();
            fs::write(device.join("name"), name).unwrap();
            fs::write(device.join("temp1_input"), value.to_string()).unwrap();
        }
        assert_eq!(temperatures(root.path()), json!({"cpuC":62.0,"ssdC":43.5}));
        fs::write(root.path().join("hwmon/hwmon0/temp1_input"), "error").unwrap();
        assert!(temperatures(root.path())["cpuC"].is_null());
        let zone = root.path().join("thermal/thermal_zone0");
        fs::create_dir_all(&zone).unwrap();
        fs::write(zone.join("type"), "x86_pkg_temp").unwrap();
        fs::write(zone.join("temp"), "58750").unwrap();
        assert_eq!(temperatures(root.path())["cpuC"], 58.75);
    }

    #[test]
    fn only_real_runtime_samples_carry_host_health_and_expired_values_clear() {
        let (tx, rx) = watch::channel(None);
        let monitor = Monitor(rx);
        let mut sample = Sample {
            at: Instant::now(),
            cores: Some(vec![23., 72.]),
            memory: Some(json!({"percent":47})),
            temperatures: json!({"cpuC":57}),
        };
        let mut frame = json!({"kind":"task_top","task_top":{"fdm_run_ms":0.125}});
        let mut heartbeat = json!({"kind":"heartbeat","state":"running"});
        tx.send(Some(sample)).unwrap();
        monitor.enrich(&mut heartbeat);
        assert!(heartbeat.get("task_top").is_none());
        monitor.enrich(&mut frame);
        assert_eq!(frame["task_top"]["cpu_cores"], json!([23., 72.]));
        assert_eq!(frame["task_top"]["temperatures"]["cpuC"], 57);
        sample = tx.send_replace(None).unwrap();
        sample.at -= MAX_AGE + Duration::from_secs(1);
        tx.send(Some(sample)).unwrap();
        monitor.enrich(&mut frame);
        assert!(frame["task_top"]["cpu_cores"].is_null());
        assert!(frame["task_top"]["memory"].is_null());
        assert!(frame["task_top"]["temperatures"].is_null());
        assert_eq!(frame["task_top"]["fdm_run_ms"], 0.125);
    }
}
