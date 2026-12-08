use super::ulog::{held, Flight, Sample};
use serde::Serialize;

const REFERENCE_V: f64 = 20.5;
const VOLTAGE_EXPONENT: i32 = 2;
const SECOND_US: u64 = 1_000_000;
const COMMAND: [f64; 18] = [
    0., 0.10, 0.20, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90,
    0.95, 1.,
];
const THRUST: [f64; 18] = [
    0., 0.01208848, 0.04835391, 0.10879630, 0.15079365, 0.20767196, 0.26719577, 0.32605820,
    0.37566138, 0.43187831, 0.48280423, 0.56084656, 0.62367725, 0.68849206, 0.76289683, 0.83829365,
    0.90575397, 1.,
];

#[derive(Serialize)]
pub(super) struct Range {
    pub(super) min: f64,
    pub(super) max: f64,
}

#[derive(Serialize)]
pub(super) struct Metrics {
    pub(super) fit_windows: usize,
    pub(super) holdout_windows: usize,
    pub(super) baseline_rmse_m_s2: f64,
    pub(super) corrected_rmse_m_s2: f64,
}

#[derive(Serialize)]
pub(super) struct ThrustPoint {
    command: f64,
    nominal_thrust_n: f64,
    corrected_thrust_n_at_reference_v: f64,
}

#[derive(Serialize)]
pub(super) struct VerticalModel {
    pub(super) scale: f64,
    pub(super) voltage_ref_v: f64,
    pub(super) voltage_exponent: i32,
    nominal_pair_curve_cmd: [f64; 18],
    nominal_pair_curve_n: [f64; 18],
    pub(super) nominal_curve_type: u8,
    pub(super) nominal_pair_tmax_n: f64,
    pub(super) servo_range_deg: [f64; 2],
    pub(super) corrected_pair_curve_near_hover: Vec<ThrustPoint>,
}

pub(super) struct Fit {
    pub(super) vertical_model: Option<VerticalModel>,
    pub(super) validation: Metrics,
    pub(super) motor_command: Range,
    pub(super) bus_voltage_v: Range,
}

pub(super) struct Curve {
    tmax: f64,
    measured: bool,
}

impl Curve {
    pub(super) fn force(&self, command: f64) -> f64 {
        if !self.measured {
            return self.tmax * command * command;
        }
        let upper = COMMAND.partition_point(|&knot| knot < command).max(1);
        let lower = upper - 1;
        let fraction = (command - COMMAND[lower]) / (COMMAND[upper] - COMMAND[lower]);
        self.tmax * (THRUST[lower] + fraction * (THRUST[upper] - THRUST[lower]))
    }
}

#[derive(Clone, Copy)]
struct Observation {
    time: u64,
    actual: f64,
    base: f64,
    regressor: f64,
    command: [f64; 4],
    voltage: f64,
}

pub(super) fn voltage_at(samples: &[Sample<f64>], time: u64) -> Option<f64> {
    let at = samples.partition_point(|sample| sample.time_us <= time);
    let before = samples.get(at.checked_sub(1)?)?;
    let after = samples.get(at)?;
    let width = after.time_us - before.time_us;
    (width <= SECOND_US
        && (5.0..=100.0).contains(&before.value)
        && (5.0..=100.0).contains(&after.value))
    .then(|| {
        before.value + (after.value - before.value) * (time - before.time_us) as f64 / width as f64
    })
}

fn observe(
    flight: &Flight,
    sample: &Sample<f64>,
    curve: &Curve,
    angle_deg: [f64; 2],
    mass: f64,
) -> Option<Observation> {
    let time = sample.time_us;
    if !sample.value.is_finite()
        || !*held(&flight.armed, time, 2 * SECOND_US)?
        || *held(&flight.on_ground, time, 2 * SECOND_US)?
        || flight
            .board_offset_changes
            .iter()
            .any(|change| time.abs_diff(*change) < 2 * SECOND_US)
    {
        return None;
    }
    let motors = held(&flight.motors, time, 150_000)?;
    let servos = held(&flight.servos, time, 150_000)?;
    let voltage = voltage_at(&flight.battery, time)?;
    if !motors.iter().all(|command| (0.2..=0.8).contains(command)) {
        return None;
    }
    let mut force = 0.;
    for (arm, angles) in servos.chunks_exact(2).enumerate() {
        let alpha = angles[0] * angle_deg[0];
        let beta = angles[1] * angle_deg[1];
        if !(-10.0..=10.0).contains(&alpha) || !(-10.0..=10.0).contains(&beta) {
            return None;
        }
        force += curve.force(motors[arm]) * alpha.to_radians().cos() * beta.to_radians().cos();
    }
    let base = force / mass;
    Some(Observation {
        time,
        actual: -sample.value,
        base,
        regressor: base * (voltage / REFERENCE_V).powi(VOLTAGE_EXPONENT),
        command: *motors,
        voltage,
    })
}

fn mean(values: impl Iterator<Item = f64>, n: usize) -> f64 {
    values.sum::<f64>() / n as f64
}

fn average_block(block: &[Observation], input_count: usize) -> Option<Observation> {
    let n = block.len();
    if n < 5
        || n * 10 < input_count * 9
        || block.last()?.time - block.first()?.time < 750_000
        || block
            .windows(2)
            .any(|pair| pair[1].time - pair[0].time > 250_000)
    {
        return None;
    }
    let actual = mean(block.iter().map(|row| row.actual), n);
    (6.5..=13.0).contains(&actual).then(|| Observation {
        time: block[0].time,
        actual,
        base: mean(block.iter().map(|row| row.base), n),
        regressor: mean(block.iter().map(|row| row.regressor), n),
        command: std::array::from_fn(|arm| mean(block.iter().map(|row| row.command[arm]), n)),
        voltage: mean(block.iter().map(|row| row.voltage), n),
    })
}

fn range(mut values: Vec<f64>) -> Range {
    values.sort_by(f64::total_cmp);
    let last = values.len() - 1;
    Range {
        min: values[last / 100],
        max: values[last - last / 100],
    }
}

pub(super) fn propulsion_setup(
    flight: &Flight,
    legacy_servo_range: Option<[f64; 2]>,
) -> Result<(Curve, [f64; 2]), String> {
    let params = &flight.parameters;
    let parameter = |name: &str| {
        params
            .get(name)
            .copied()
            .ok_or_else(|| format!("ULog 缺少参数 {name}"))
    };
    if parameter("SYS_AUTOSTART")? != 19002. || parameter("SYS_HITL")? != 0. || flight.sitl {
        return Err("请选择 MorphQuad2（机架 19002）的实飞日志".into());
    }
    let tmax = parameter("CA_MQ_TMAX")?;
    let curve_type = parameter("CA_MQ_TCURVE")?;
    let angles = match legacy_servo_range {
        Some(legacy)
            if !params.contains_key("CA_MQ_ARANGE") && !params.contains_key("CA_MQ_BRANGE") =>
        {
            legacy
        }
        _ => [parameter("CA_MQ_ARANGE")?, parameter("CA_MQ_BRANGE")?],
    };
    if ![0., 1.].contains(&curve_type)
        || !(0.1..=1_000.0).contains(&tmax)
        || !angles.iter().all(|value| (1.0..=180.0).contains(value))
    {
        return Err("日志中的 MorphQuad 推力曲线或舵机范围无效".into());
    }
    Ok((
        Curve {
            tmax,
            measured: curve_type == 1.,
        },
        angles,
    ))
}

pub(super) fn identify(flight: &Flight, mass: f64) -> Result<Fit, String> {
    let (curve, angles) = propulsion_setup(flight, None)?;
    let mut rows = Vec::new();
    let mut observations = Vec::new();
    for block in flight
        .acceleration
        .chunk_by(|a, b| a.time_us / SECOND_US == b.time_us / SECOND_US)
    {
        observations.clear();
        observations.extend(
            block
                .iter()
                .filter_map(|row| observe(flight, row, &curve, angles, mass)),
        );
        rows.extend(average_block(&observations, block.len()));
    }

    if rows.len() < 34 {
        return Err(format!(
            "有效的近悬停数据只有 {} 秒，需要至少 34 秒。请使用包含电机、舵机、电池、加速度、解锁和着地状态的实飞日志。",
            rows.len()
        ));
    }
    // Fit on early windows and reserve later windows to check generalization within this flight.
    let cutoff = rows.len() * 2 / 3;
    let training = &rows[..cutoff];
    let holdout = &rows[cutoff + 1..];
    let numerator = training
        .iter()
        .map(|row| row.regressor * row.actual)
        .sum::<f64>();
    let denominator = training
        .iter()
        .map(|row| row.regressor.powi(2))
        .sum::<f64>();
    let scale = numerator / denominator;
    if !(0.2..=5.0).contains(&scale) {
        return Err("推力倍率超出可接受范围，请核对实飞质量与日志中的动力配置".into());
    }
    let baseline = mean(
        holdout.iter().map(|row| (row.actual - row.base).powi(2)),
        holdout.len(),
    )
    .sqrt();
    let corrected = mean(
        holdout
            .iter()
            .map(|row| (row.actual - scale * row.regressor).powi(2)),
        holdout.len(),
    )
    .sqrt();
    let motor_command = range(training.iter().flat_map(|row| row.command).collect());
    let bus_voltage_v = range(training.iter().map(|row| row.voltage).collect());
    let vertical_model = (baseline > 0. && corrected <= 0.98 * baseline).then(|| {
        let mut commands = Vec::from([motor_command.min]);
        commands.extend(
            COMMAND
                .into_iter()
                .filter(|&cmd| cmd > motor_command.min && cmd < motor_command.max),
        );
        if motor_command.max > motor_command.min {
            commands.push(motor_command.max);
        }
        let corrected_pair_curve_near_hover = commands
            .into_iter()
            .map(|command| {
                let nominal = curve.force(command);
                ThrustPoint {
                    command,
                    nominal_thrust_n: nominal,
                    corrected_thrust_n_at_reference_v: scale * nominal,
                }
            })
            .collect();
        VerticalModel {
            scale,
            voltage_ref_v: REFERENCE_V,
            voltage_exponent: VOLTAGE_EXPONENT,
            nominal_pair_curve_cmd: COMMAND,
            nominal_pair_curve_n: COMMAND.map(|command| curve.force(command)),
            nominal_curve_type: u8::from(curve.measured),
            nominal_pair_tmax_n: curve.tmax,
            servo_range_deg: angles,
            corrected_pair_curve_near_hover,
        }
    });
    Ok(Fit {
        vertical_model,
        validation: Metrics {
            fit_windows: training.len(),
            holdout_windows: holdout.len(),
            baseline_rmse_m_s2: baseline,
            corrected_rmse_m_s2: corrected,
        },
        motor_command,
        bus_voltage_v,
    })
}
