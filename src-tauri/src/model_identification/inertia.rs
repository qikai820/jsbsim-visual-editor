use super::ulog::{held, rpm_at, Flight, Sample};
use serde::Serialize;

const SECOND_US: u64 = 1_000_000;
const WINDOW_US: u64 = 250_000;
const MAX_RATE_GAP_US: u64 = 60_000;
const MIN_FIT_WINDOWS: usize = 12;
const MIN_HOLDOUT_WINDOWS: usize = 4;

#[derive(Clone, Copy, Default)]
pub(super) struct TimeRange {
    start_us: u64,
    end_us: Option<u64>,
}

impl TimeRange {
    pub(super) fn new(start: Option<f64>, end: Option<f64>) -> Result<Self, String> {
        let to_microseconds = |seconds: f64| {
            (0. ..=(u64::MAX as f64 / SECOND_US as f64))
                .contains(&seconds)
                .then_some((seconds * SECOND_US as f64).round() as u64)
                .ok_or("日志时间须为非负秒数")
        };
        let start_us = start.map(to_microseconds).transpose()?.unwrap_or_default();
        let end_us = end.map(to_microseconds).transpose()?;
        if end_us.is_some_and(|end| end <= start_us) {
            return Err("结束时间须晚于起始时间".into());
        }
        Ok(Self { start_us, end_us })
    }
}

#[derive(Serialize)]
pub(super) struct Estimate {
    pub(super) airframe: Option<u16>,
    pub(super) hil: Option<bool>,
    pub(super) axes: Vec<AxisEstimate>,
}

#[derive(Serialize)]
pub(super) struct AxisEstimate {
    pub(super) axis: &'static str,
    value: Option<f64>,
    status: &'static str,
    fit_windows: usize,
    holdout_windows: usize,
    holdout_rmse_rad_s2: Option<f64>,
    holdout_r2: Option<f64>,
}

struct RpmModel {
    thrust_coefficient: f64,
    half_length: f64,
    half_width: f64,
    servo_ranges: [f64; 2],
    max_motor_command: f64,
}

impl RpmModel {
    fn new(flight: &Flight, thrust_coefficient: f64) -> Result<Self, String> {
        if flight.parameters.get("SYS_AUTOSTART") != Some(&19002.)
            || flight.parameters.get("SYS_HITL") != Some(&0.)
            || flight.sitl
        {
            return Err("转速法需要 MorphQuad2（机架 19002）的实飞 ULog".into());
        }
        let parameter = |name: &str, min: f64, max: f64| {
            flight
                .parameters
                .get(name)
                .copied()
                .filter(|value| (min..=max).contains(value))
                .ok_or_else(|| format!("ULog 缺少有效的 {name} 参数"))
        };
        Ok(Self {
            thrust_coefficient,
            half_length: parameter("CA_MQ_L", 0.01, 5.)?,
            half_width: parameter("CA_MQ_B", 0.01, 5.)?,
            servo_ranges: [
                parameter("CA_MQ_ARANGE", 1., 180.)?,
                parameter("CA_MQ_BRANGE", 1., 180.)?,
            ],
            max_motor_command: parameter("CA_MQ_MMAX", 0.1, 1.)?,
        })
    }

    fn torque(&self, flight: &Flight, time: u64) -> Option<[f64; 3]> {
        let motors = held(&flight.motors, time, 150_000)?;
        let servos = held(&flight.servos, time, 150_000)?;
        if !motors
            .iter()
            .all(|&motor| (0.05..self.max_motor_command - 0.02).contains(&motor))
            || !servos
                .iter()
                .enumerate()
                .all(|(i, servo)| (servo * self.servo_ranges[i % 2]).abs() <= 2.)
        {
            return None;
        }
        // With verified neutral gimbals, each group's force is along -Z in body FRD.
        let [front_right, front_left, rear_left, rear_right] = [
            self.thrust(&flight.rpm[0], time)?,
            self.thrust(&flight.rpm[1], time)?,
            self.thrust(&flight.rpm[2], time)?,
            self.thrust(&flight.rpm[3], time)?,
        ];
        Some([
            self.half_width * (front_left + rear_left - front_right - rear_right),
            self.half_length * (front_right + front_left - rear_left - rear_right),
            0.,
        ])
    }

    fn thrust(&self, samples: &[Sample<f64>], time: u64) -> Option<f64> {
        let rpm = rpm_at(samples, time)?;
        let thrust = self.thrust_coefficient * (rpm / 1_000.).powi(2);
        thrust.is_finite().then_some(thrust)
    }
}

#[derive(Clone, Copy)]
struct Point {
    time: u64,
    rate: [f64; 3],
    input: [f64; 3],
}

fn point(flight: &Flight, sample: &Sample<[f64; 3]>, rpm: Option<&RpmModel>) -> Option<Point> {
    let time = sample.time_us;
    if !*held(&flight.armed, time, 2 * SECOND_US)?
        || *held(&flight.on_ground, time, 2 * SECOND_US)?
        || held(&flight.allocation_ok, time, 300_000) == Some(&false)
        || !sample.value.iter().all(|rate| rate.is_finite())
    {
        return None;
    }
    let input = if let Some(model) = rpm {
        model.torque(flight, time)?
    } else {
        let input = *held(&flight.torque_commands, time, MAX_RATE_GAP_US)?;
        if !input.iter().all(|value| value.abs() < 0.98) {
            return None;
        }
        input
    };
    Some(Point {
        time,
        rate: sample.value,
        input,
    })
}

#[derive(Clone, Copy)]
struct Window {
    input: f64,
    acceleration: f64,
}

struct Integration {
    first: Point,
    impulse: [f64; 3],
    cross_rates: [f64; 3],
}

impl Integration {
    fn new(first: &Point) -> Self {
        Self {
            first: *first,
            impulse: [0.; 3],
            cross_rates: [0.; 3],
        }
    }

    fn step(&mut self, previous: &Point, current: &Point, seconds: f64) {
        for axis in 0..3 {
            self.impulse[axis] += (previous.input[axis] + current.input[axis]) * seconds * 0.5;
            let j = (axis + 1) % 3;
            let k = (axis + 2) % 3;
            self.cross_rates[axis] = self.cross_rates[axis].max(
                (previous.rate[j] * previous.rate[k])
                    .abs()
                    .max((current.rate[j] * current.rate[k]).abs()),
            );
        }
    }

    fn finish(&self, end: &Point, windows: &mut [Vec<Window>; 3], axes: usize) {
        let dt = (end.time - self.first.time) as f64 / SECOND_US as f64;
        let delta: [f64; 3] = std::array::from_fn(|axis| end.rate[axis] - self.first.rate[axis]);
        for (axis, rows) in windows.iter_mut().enumerate().take(axes) {
            let other_delta = delta[(axis + 1) % 3].abs().max(delta[(axis + 2) % 3].abs());
            if self.cross_rates[axis] <= 0.20 && other_delta <= (0.75 * delta[axis].abs()).max(0.10)
            {
                rows.push(Window {
                    input: self.impulse[axis] / dt,
                    acceleration: delta[axis] / dt,
                });
            }
        }
    }
}

fn integrate(
    flight: &Flight,
    rpm: Option<&RpmModel>,
    axes: usize,
    time_range: TimeRange,
) -> [Vec<Window>; 3] {
    let mut windows = std::array::from_fn(|_| Vec::new());
    let mut previous: Option<Point> = None;
    let mut span: Option<Integration> = None;
    let start = flight.start_time_us.saturating_add(time_range.start_us);
    let end = time_range.end_us.map_or(u64::MAX, |offset| {
        flight.start_time_us.saturating_add(offset)
    });
    let first = flight
        .rates
        .partition_point(|sample| sample.time_us < start);
    let last = flight.rates.partition_point(|sample| sample.time_us <= end);
    for sample in &flight.rates[first..last] {
        let Some(current) = point(flight, sample, rpm) else {
            previous = None;
            span = None;
            continue;
        };
        if let Some(prev) = previous.as_ref() {
            let gap = current.time - prev.time;
            if gap == 0 {
                continue;
            }
            if gap <= MAX_RATE_GAP_US {
                let integration = span.get_or_insert_with(|| Integration::new(prev));
                integration.step(prev, &current, gap as f64 / SECOND_US as f64);
                if current.time - integration.first.time >= WINDOW_US {
                    integration.finish(&current, &mut windows, axes);
                    // Do not reuse the final sample in the next window.
                    previous = None;
                    span = None;
                    continue;
                }
            } else {
                span = None;
            }
        }
        previous = Some(current);
    }
    windows
}

fn fit(axis: &'static str, rows: &[Window], calibrated: bool) -> AxisEstimate {
    let holdout = rows.len() / 4;
    let (train, test) = rows.split_at(rows.len() - holdout);
    let mut result = AxisEstimate {
        axis,
        value: None,
        status: "too_few_windows",
        fit_windows: train.len(),
        holdout_windows: test.len(),
        holdout_rmse_rad_s2: None,
        holdout_r2: None,
    };
    if train.len() < MIN_FIT_WINDOWS || test.len() < MIN_HOLDOUT_WINDOWS {
        return result;
    }
    let mean_input = train.iter().map(|row| row.input).sum::<f64>() / train.len() as f64;
    let mean_accel = train.iter().map(|row| row.acceleration).sum::<f64>() / train.len() as f64;
    let minimum_input = if calibrated { 0.025 } else { 0.005 };
    let has_both_directions = |rows: &[Window]| {
        rows.iter()
            .filter(|row| row.input - mean_input > minimum_input)
            .count()
            >= 2
            && rows
                .iter()
                .filter(|row| row.input - mean_input < -minimum_input)
                .count()
                >= 2
    };
    let input_energy = train
        .iter()
        .map(|row| (row.input - mean_input).powi(2))
        .sum::<f64>();
    result.status = "low_excitation";
    if !has_both_directions(train) || !has_both_directions(test) {
        return result;
    }
    let covariance = train
        .iter()
        .map(|row| (row.input - mean_input) * (row.acceleration - mean_accel))
        .sum::<f64>();
    let gain = covariance / input_energy;
    let test_mean = test.iter().map(|row| row.acceleration).sum::<f64>() / test.len() as f64;
    let test_energy = test
        .iter()
        .map(|row| (row.acceleration - test_mean).powi(2))
        .sum::<f64>();
    let test_rms = (test_energy / test.len() as f64).sqrt();
    if test_rms < 0.10 {
        return result;
    }
    let residual = test
        .iter()
        .map(|row| (row.acceleration - mean_accel - gain * (row.input - mean_input)).powi(2))
        .sum::<f64>();
    let r2 = 1. - residual / test_energy;
    result.holdout_rmse_rad_s2 = Some((residual / test.len() as f64).sqrt());
    result.holdout_r2 = Some(r2);
    if gain <= 0. || !gain.is_finite() || !r2.is_finite() || r2 < 0.25 {
        result.status = "holdout_failed";
        return result;
    }
    result.value = Some(if calibrated { gain.recip() } else { gain });
    result.status = "estimated";
    result
}

pub(super) fn identify(
    flight: &Flight,
    thrust_coefficient: Option<f64>,
    time_range: TimeRange,
) -> Result<Estimate, String> {
    let rpm = thrust_coefficient
        .map(|coefficient| RpmModel::new(flight, coefficient))
        .transpose()?;
    let axes = if rpm.is_some() { 2 } else { 3 };
    let windows = integrate(flight, rpm.as_ref(), axes, time_range);
    Ok(Estimate {
        airframe: flight
            .parameters
            .get("SYS_AUTOSTART")
            .map(|airframe| *airframe as u16),
        hil: flight.parameters.get("SYS_HITL").map(|hitl| *hitl != 0.),
        axes: ["roll", "pitch", "yaw"]
            .into_iter()
            .take(axes)
            .enumerate()
            .map(|(index, axis)| fit(axis, &windows[index], rpm.is_some()))
            .collect(),
    })
}
