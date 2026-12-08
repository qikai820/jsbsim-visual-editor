use super::{
    fit::{propulsion_setup, voltage_at, Curve},
    ulog::{held, rpm_at, Flight, LocalMotion, Sample},
};
use serde::{Deserialize, Serialize};

const SECOND: u64 = 1_000_000;
const RELATIVE_BANDS: &[f64] = &[0.05, 0.20, 0.40, 0.60, 0.90, 1.30];
const RANGE_BANDS: &[f64] = &[0., 0.5, 1., 1.5, 2., 3., 4.];
const MIN_REFERENCE_WINDOWS: usize = 4;
const MIN_FLIGHTS_PER_ROW: usize = 3;

// These logged PX4 revisions encode normalized servo outputs with kServoAngleRange = pi.
const FIXED_SERVO_RANGE_REVISIONS: &[&str] = &[
    "18bde9db8cd087bc6b0640b7ad4bd386d9572689",
    "1dc22ec9949a492dd8b1c82dd3322efe367c1a51",
    "556f30e2447eabbfe613f0dd331f8be4a4360dff",
    "707a3c1c4f64717c67ad54612b3565fc153b15b4",
    "b469f1d3c32445fdab017d0d8e41a8071a14d999",
    "e35b57565be4c33bc5f617e7ab9dcc7eae7682ff",
];

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GroundEffectMethod {
    Commands,
    Rpm,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundEffectSettings {
    pub(super) method: GroundEffectMethod,
    rotor_radius_m: Option<f64>,
    hub_offset_m: Option<f64>,
}

impl GroundEffectSettings {
    pub(super) fn validate(self) -> Result<Self, String> {
        if self.method == GroundEffectMethod::Rpm
            && (!self.rotor_radius_m.is_some_and(|r| r.is_finite() && r > 0.)
                || !self.hub_offset_m.is_some_and(f64::is_finite))
        {
            return Err("转速与测距法需要桨半径和桨毂相对测高参考点的偏移（米）".into());
        }
        Ok(self)
    }

    fn bands(self) -> &'static [f64] {
        if self.method == GroundEffectMethod::Rpm {
            RANGE_BANDS
        } else {
            RELATIVE_BANDS
        }
    }
}

#[derive(Serialize)]
pub struct FlightEvidence {
    source: String,
    error: Option<String>,
    selected_windows: usize,
    reference_windows: usize,
    bins: Vec<FlightBand>,
}

impl FlightEvidence {
    pub(super) fn failed(source: String, error: String) -> Self {
        Self {
            source,
            error: Some(error),
            selected_windows: 0,
            reference_windows: 0,
            bins: Vec::new(),
        }
    }
}

#[derive(Serialize)]
struct FlightBand {
    band: usize,
    windows: usize,
    factor: f64,
    start_s: f64,
    end_s: f64,
}

#[derive(Serialize)]
pub struct GroundEffectReport {
    settings: GroundEffectSettings,
    flights: Vec<FlightEvidence>,
    bands: Vec<BandSummary>,
    holdout_rmse_neutral: Option<f64>,
    holdout_rmse_fitted: Option<f64>,
    thrust_factor: Option<Vec<[f64; 2]>>,
}

#[derive(Serialize)]
struct BandSummary {
    lower: f64,
    upper: f64,
    flights: usize,
    windows: usize,
    median: Option<f64>,
    min: Option<f64>,
    max: Option<f64>,
}

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some((values[(values.len() - 1) / 2] + values[middle]) / 2.)
}

struct Anchor {
    time: u64,
    xyz: [f64; 3],
    reset: [u8; 2],
}

fn ground_anchors(flight: &Flight) -> Vec<Anchor> {
    let mut anchors = Vec::new();
    for pair in flight
        .landed
        .windows(2)
        .filter(|pair| pair[0].value != pair[1].value)
    {
        let event = &pair[1];
        let (from, to) = if event.value {
            (
                event.time_us.saturating_add(150_000),
                event.time_us.saturating_add(2_800_000),
            )
        } else {
            (
                event.time_us.saturating_sub(2_800_000),
                event.time_us.saturating_sub(250_000),
            )
        };
        let first = flight
            .motion
            .partition_point(|sample| sample.time_us < from);
        let last = flight.motion.partition_point(|sample| sample.time_us <= to);
        let points: Vec<_> = flight.motion[first..last]
            .iter()
            .filter(|sample| {
                sample.value.z_valid
                    && sample.value.xyz.iter().all(|v| v.is_finite())
                    && sample.value.velocity[2].abs() < 0.25
                    && held(&flight.landed, sample.time_us, 2 * SECOND) == Some(&true)
            })
            .collect();
        if points.len() < 4 {
            continue;
        }
        let reset = points[0].value.reset;
        let mut zs: Vec<_> = points.iter().map(|sample| sample.value.xyz[2]).collect();
        let z = median(&mut zs).expect("ground samples");
        if points.iter().any(|sample| sample.value.reset != reset)
            || zs[zs.len() - 1] - zs[0] > 0.15
        {
            continue;
        }
        let horizontal = |axis: usize| {
            median(
                &mut points
                    .iter()
                    .map(|sample| sample.value.xyz[axis])
                    .collect::<Vec<_>>(),
            )
            .expect("ground samples")
        };
        anchors.push(Anchor {
            time: event.time_us,
            xyz: [horizontal(0), horizontal(1), z],
            reset,
        });
    }
    anchors
}

fn position_above_pad(anchors: &[Anchor], time: u64, motion: &LocalMotion) -> Option<(usize, f64)> {
    let (index, anchor) = anchors
        .iter()
        .enumerate()
        .filter(|(_, anchor)| {
            anchor.reset == motion.reset
                && time.abs_diff(anchor.time) < 60 * SECOND
                && (motion.xyz[0] - anchor.xyz[0]).hypot(motion.xyz[1] - anchor.xyz[1]) < 2.
        })
        .min_by_key(|(_, anchor)| time.abs_diff(anchor.time))?;
    let height = anchor.xyz[2] - motion.xyz[2];
    (height.is_finite() && height >= -0.05).then_some((index, height))
}

struct Observation {
    time: u64,
    anchor: usize,
    height: f64,
    force_proxy: f64,
    specific_force: f64,
    voltage: f64,
    mean_command: f64,
}

fn stable_flag(samples: &[Sample<bool>], time: u64, expected: bool, max_age: u64) -> bool {
    let next = samples.partition_point(|sample| sample.time_us <= time);
    let before = next.checked_sub(1).and_then(|index| samples.get(index));
    before.is_some_and(|sample| time - sample.time_us <= max_age && sample.value == expected)
        && samples
            .get(next)
            .is_none_or(|sample| sample.time_us - time > 250_000 || sample.value == expected)
}

fn observe(
    flight: &Flight,
    acceleration: &Sample<f64>,
    setup: &(Curve, [f64; 2]),
    settings: GroundEffectSettings,
    anchors: &[Anchor],
) -> Option<Observation> {
    let time = acceleration.time_us;
    let specific_force = -acceleration.value;
    if !(7.0..=12.7).contains(&specific_force)
        || !*held(&flight.armed, time, 2 * SECOND)?
        || *held(&flight.on_ground, time, 2 * SECOND)?
        || !stable_flag(&flight.actuation_available, time, true, SECOND)
        || !stable_flag(&flight.failsafe, time, false, SECOND)
        || (!flight.battery_critical.is_empty()
            && !stable_flag(&flight.battery_critical, time, false, SECOND))
        || *held(&flight.attitude_cosine, time, 200_000)? < 9_f64.to_radians().cos()
        || flight
            .board_offset_changes
            .iter()
            .any(|&change| time.abs_diff(change) < 2 * SECOND)
    {
        return None;
    }
    let motion = held(&flight.motion, time, 200_000)?;
    let [vx, vy, vz] = motion.velocity;
    let speed = vx.hypot(vy);
    let rate_squared = held(&flight.rates, time, 200_000)?
        .iter()
        .map(|rate| rate * rate)
        .sum::<f64>();
    if !motion.z_valid
        || !motion.velocity_valid
        || !(0. ..0.65).contains(&speed)
        || !(-0.50..=0.50).contains(&vz)
        || !(0. ..0.16).contains(&rate_squared)
    {
        return None;
    }
    let commands = held(&flight.motors, time, 180_000)?;
    let servo = held(&flight.servos, time, 180_000)?;
    if !commands.iter().all(|cmd| (0.12..0.85).contains(cmd)) {
        return None;
    }
    let is_rpm = settings.method == GroundEffectMethod::Rpm;
    let (anchor, height, voltage) = if is_rpm {
        let h = (motion.range_height? + settings.hub_offset_m?) / settings.rotor_radius_m?;
        if h < 0. || !h.is_finite() {
            return None;
        }
        (0, h, 0.)
    } else {
        let (anchor, height) = position_above_pad(anchors, time, motion)?;
        let voltage = voltage_at(&flight.battery, time)?;
        if !(15. ..28.).contains(&voltage) {
            return None;
        }
        (anchor, height, voltage)
    };
    let mut force_proxy = 0.;
    for (group, pair) in servo.chunks_exact(2).enumerate() {
        let alpha = pair[0] * setup.1[0];
        let beta = pair[1] * setup.1[1];
        let max_angle = if is_rpm { 2. } else { 8. };
        if !(-max_angle..=max_angle).contains(&alpha) || !(-max_angle..=max_angle).contains(&beta) {
            return None;
        }
        let thrust = if is_rpm {
            (rpm_at(&flight.rpm[group], time)? / 1000.).powi(2)
        } else {
            setup.0.force(commands[group]) * (voltage / 20.5).powi(2)
        };
        force_proxy += thrust * alpha.to_radians().cos() * beta.to_radians().cos();
    }
    Some(Observation {
        time,
        anchor,
        height,
        force_proxy,
        specific_force,
        voltage,
        mean_command: commands.iter().sum::<f64>() / 4.,
    })
}

struct Window {
    start: u64,
    end: u64,
    anchor: usize,
    height: f64,
    gain: f64,
    voltage: f64,
}

fn stable_window(samples: &[Observation], height_span: f64) -> Option<Window> {
    let start = samples.first()?;
    let end = samples.last()?;
    if samples.len() < 5
        || end.time - start.time < 300_000
        || samples
            .windows(2)
            .any(|pair| pair[1].time - pair[0].time > 130_000)
        || samples.iter().any(|row| row.anchor != start.anchor)
    {
        return None;
    }
    let span = |field: fn(&Observation) -> f64| {
        let (min, max) = samples
            .iter()
            .map(field)
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), value| {
                (low.min(value), high.max(value))
            });
        max - min
    };
    if span(|row| row.height) > height_span || span(|row| row.mean_command) > 0.06 {
        return None;
    }
    Some(Window {
        start: start.time,
        end: end.time,
        anchor: start.anchor,
        height: median(&mut samples.iter().map(|row| row.height).collect::<Vec<_>>())?,
        gain: samples.iter().map(|row| row.specific_force).sum::<f64>()
            / samples.iter().map(|row| row.force_proxy).sum::<f64>(),
        voltage: samples.iter().map(|row| row.voltage).sum::<f64>() / samples.len() as f64,
    })
}

pub(super) fn analyze(
    source: &str,
    flight: &Flight,
    settings: GroundEffectSettings,
) -> Result<FlightEvidence, String> {
    let legacy_servo_range = FIXED_SERVO_RANGE_REVISIONS
        .contains(&flight.software_revision.as_str())
        .then_some([180., 180.]);
    let setup = propulsion_setup(flight, legacy_servo_range)?;
    let is_rpm = settings.method == GroundEffectMethod::Rpm;
    if is_rpm
        && !flight
            .motion
            .iter()
            .any(|row| row.value.range_height.is_some())
    {
        return Err("ULog 缺少有测距支持的有效离地高度".into());
    }
    let anchors = if is_rpm {
        Vec::new()
    } else {
        ground_anchors(flight)
    };
    if !is_rpm && anchors.is_empty() {
        return Err("ULog 未记录可用的起降地面基准".into());
    }
    let height_span = if is_rpm {
        0.17 / settings.rotor_radius_m.expect("validated radius")
    } else {
        0.17
    };
    let windows: Vec<_> = flight
        .acceleration
        .chunk_by(|a, b| a.time_us / 500_000 == b.time_us / 500_000)
        .filter_map(|block| {
            let samples: Vec<_> = block
                .iter()
                .filter_map(|row| observe(flight, row, &setup, settings, &anchors))
                .collect();
            stable_window(&samples, height_span)
        })
        .collect();
    let band_edges = settings.bands();
    let far_start = band_edges[band_edges.len() - 1];
    let far_limit = if is_rpm { 16. } else { 6. };
    let reference: Vec<_> = windows
        .iter()
        .filter(|row| (far_start..=far_limit).contains(&row.height))
        .collect();
    let timestamp_seconds = |t: u64| t.saturating_sub(flight.start_time_us) as f64 / SECOND as f64;
    let mut bins = Vec::new();
    for (band, edges) in band_edges.windows(2).enumerate() {
        let mut ratios = Vec::new();
        let mut start = u64::MAX;
        let mut end = 0;
        for row in windows
            .iter()
            .filter(|row| (edges[0]..edges[1]).contains(&row.height))
        {
            let mut baseline: Vec<_> = reference
                .iter()
                .filter(|candidate| {
                    candidate.anchor == row.anchor
                        && (candidate.voltage - row.voltage).abs() <= 0.65
                })
                .map(|candidate| candidate.gain)
                .collect();
            if baseline.len() < MIN_REFERENCE_WINDOWS {
                continue;
            }
            if let Some(reference_gain) = median(&mut baseline) {
                ratios.push(row.gain / reference_gain);
                start = start.min(row.start);
                end = end.max(row.end);
            }
        }
        if ratios.len() >= 2 {
            bins.push(FlightBand {
                band,
                windows: ratios.len(),
                factor: median(&mut ratios).expect("flight bin"),
                start_s: timestamp_seconds(start),
                end_s: timestamp_seconds(end),
            });
        }
    }
    Ok(FlightEvidence {
        source: source.into(),
        error: None,
        selected_windows: windows.len(),
        reference_windows: reference.len(),
        bins,
    })
}

pub(super) fn summarize(
    settings: GroundEffectSettings,
    flights: Vec<FlightEvidence>,
) -> GroundEffectReport {
    let mut holdout = Vec::new();
    let mut candidate = Vec::new();
    let bands: Vec<_> = settings
        .bands()
        .windows(2)
        .enumerate()
        .map(|(index, edges)| {
            let rows: Vec<_> = flights
                .iter()
                .flat_map(|flight| &flight.bins)
                .filter(|row| row.band == index)
                .collect();
            let mut values: Vec<_> = rows.iter().map(|row| row.factor).collect();
            let middle = median(&mut values);
            if values.len() >= MIN_FLIGHTS_PER_ROW {
                for (i, &observed) in values.iter().enumerate() {
                    let mut others = values.clone();
                    others.remove(i);
                    let predicted = median(&mut others).expect("holdout training");
                    holdout.push(((observed - 1.).powi(2), (observed - predicted).powi(2)));
                }
                candidate.push([(edges[0] + edges[1]) * 0.5, middle.expect("supported band")]);
            }
            BandSummary {
                lower: edges[0],
                upper: edges[1],
                flights: rows.len(),
                windows: rows.iter().map(|row| row.windows).sum(),
                median: middle,
                min: values.first().copied(),
                max: values.last().copied(),
            }
        })
        .collect();
    let neutral_rmse = (!holdout.is_empty())
        .then(|| (holdout.iter().map(|row| row.0).sum::<f64>() / holdout.len() as f64).sqrt());
    let fitted_rmse = (!holdout.is_empty())
        .then(|| (holdout.iter().map(|row| row.1).sum::<f64>() / holdout.len() as f64).sqrt());
    let passed = neutral_rmse
        .zip(fitted_rmse)
        .is_some_and(|(neutral, fitted)| neutral > 0. && fitted <= 0.9 * neutral);
    let thrust_factor = (settings.method == GroundEffectMethod::Rpm
        && candidate.len() >= 2
        && candidate.first().is_some_and(|point| point[0] < 1.5)
        && passed)
        .then(|| {
            candidate.push([4., 1.]);
            candidate
        });
    GroundEffectReport {
        settings,
        flights,
        bands,
        holdout_rmse_neutral: neutral_rmse,
        holdout_rmse_fitted: fitted_rmse,
        thrust_factor,
    }
}

#[cfg(test)]
mod tests {
    use super::{stable_flag, Sample, SECOND};

    #[test]
    fn rejects_windows_at_or_after_actuator_disable_even_while_vehicle_remains_armed() {
        let actuator_enabled = [
            Sample {
                time_us: 1_000_000,
                value: true,
            },
            Sample {
                time_us: 1_500_000,
                value: false,
            },
            Sample {
                time_us: 2_000_000,
                value: false,
            },
        ];
        assert!(stable_flag(&actuator_enabled, 1_200_000, true, SECOND));
        assert!(!stable_flag(&actuator_enabled, 1_400_000, true, SECOND));
        assert!(!stable_flag(&actuator_enabled, 1_700_000, true, SECOND));
        assert!(!stable_flag(&actuator_enabled, 4_000_000, true, SECOND));
    }
}
