"""Estimate ALTCTL stick-to-attitude response from timestamped HIL samples."""

import contextlib
import json
import sys


def crossing(x, y, level):
    edges = np.flatnonzero((y[:-1] >= level) & (y[1:] < level))
    if not edges.size:
        return None
    i = edges[0]
    return float(x[i] + (x[i + 1] - x[i]) * (level - y[i]) / (y[i + 1] - y[i]))


def frequency_metrics(times, inputs, output, yaw):
    result = {"bandwidthHz": None, "phaseDelayMs": None, "coherence": None}
    start_hz = 0.25 if yaw else 0.45
    fft = FreqIdenSIMO(times, 2 * np.pi * start_hz, 2 * np.pi * 8, inputs, output,
                      win_num=4, uniform_input=True)
    omega, response, coherence, power, _, _ = fft.get_freq_iden()
    if yaw:
        # Convert yaw-rate response to yaw-angle response at each frequency.
        response = response / (1j * omega)
    hz = omega / (2 * np.pi)
    supported = ((hz >= 1.16 * start_hz) & (hz <= 7.5) & np.isfinite(response) &
                 (coherence >= 0.65) & (np.abs(power) >= np.max(np.abs(power)) * 0.01))
    indices = np.flatnonzero(supported)
    # Omit weak bins. Short holes can be bridged by nearby coherent points,
    # whereas wide gaps cannot support interpolation or a phase-delay fit.
    regions = np.split(indices, np.flatnonzero(np.diff(hz[indices]) > 0.12) + 1)
    band = next((region for region in regions if region.size >= 5 and hz[region[0]] <= 1.2), None)
    if band is None:
        result["reason"] = "sweepCoherence"
        return result

    omega, h = omega[band], response[band]
    phase = np.unwrap(np.angle(h))
    expected_phase = -np.pi / 2 if yaw else 0.
    phase -= 2 * np.pi * np.round((phase[0] - expected_phase) / (2 * np.pi))
    gain = 20 * np.log10(np.abs(h))
    phase_bw = crossing(omega, phase, -0.75 * np.pi)
    w180 = crossing(omega, phase, -np.pi)
    result["coherence"] = float(np.median(coherence[band]))
    result["coherentBandHz"] = [float(omega[0] / (2 * np.pi)), float(omega[-1] / (2 * np.pi))]
    if phase_bw is not None:
        bandwidth = phase_bw
        if yaw:
            gain_bw = None if w180 is None else crossing(omega, gain, np.interp(w180, omega, gain) + 6)
            bandwidth = min(phase_bw, gain_bw) if gain_bw is not None else None
        if bandwidth is not None:
            result["bandwidthHz"] = bandwidth / (2 * np.pi)

    if w180 is not None and 2 * w180 <= omega[-1]:
        interior = (omega > w180) & (omega < 2 * w180)
        span = np.r_[w180, omega[interior], 2 * w180]
        slope = np.polyfit(span, np.interp(span, omega, phase), 1)[0]
        if slope < 0:
            result["phaseDelayMs"] = float(-500 * slope)
    if result["bandwidthHz"] is None or result["phaseDelayMs"] is None:
        result["reason"] = "phaseCoverage"
    return result


def step_metrics(samples, commands, step_start, yaw):
    t = samples[:, 0] - step_start
    subsequent = commands[(commands[:, 0] > step_start) & (commands[:, 1] < 0), 0]
    stop = min(1.35, subsequent[0] - step_start) if subsequent.size else 1.35
    before = (-0.5 <= t) & (t < 0)
    during = (0. <= t) & (t < stop)
    if np.count_nonzero(before) < 8 or np.count_nonzero(during) < 25:
        return None
    y = np.rad2deg(samples[:, 2] if yaw else np.unwrap(samples[:, 1]))
    y -= np.median(y[before])
    t, y = t[during], y[during]
    early = y[(t > stop - 0.4) & (t < stop - 0.2)]
    late = y[t >= stop - 0.2]
    if not early.size or not late.size:
        return None
    final = float(np.median(late))
    result = {"unit": "deg/s" if yaw else "deg", "final": None, "riseMs": None,
              "settleMs": None, "overshootPct": None, "peak": float(np.max(np.abs(y))),
              "curve": [[round(float(x), 4), round(float(v), 4)] for x, v in zip(t[::2], y[::2])]}
    if final < (1.0 if yaw else 0.35) or abs(np.median(early) - final) > 0.12 * final:
        result["reason"] = "stepPlateau"
        return result
    result["final"] = final
    t10 = crossing(t, -y, -0.1 * final)
    t90 = crossing(t, -y, -0.9 * final)
    if t10 is not None and t90 is not None and t90 >= t10:
        result["riseMs"] = (t90 - t10) * 1000
    outside = np.flatnonzero(np.abs(y - final) > 0.05 * final)
    settled = outside[-1] + 1 if outside.size else 0
    if settled < len(t) and t[-1] - t[settled] >= 0.15:
        result["settleMs"] = float(1000 * t[settled])
    result["overshootPct"] = float(max(0, 100 * (np.max(y) / final - 1)))
    return result


def assess(data):
    samples = np.asarray(data["samples"], dtype=float)
    commands = np.asarray(data["commands"], dtype=float)
    if samples.ndim != 2 or commands.ndim != 2 or data["sweep"] is None or data["step"] is None:
        return {"reason": "insufficientSamples"}
    sweep = data["sweep"]
    yaw = data["axis"] == "yaw"
    step = step_metrics(samples, commands, data["step"], yaw)
    feedback = samples[(samples[:, 0] >= sweep) & (samples[:, 0] <= sweep + 32.)]
    sent = commands[(commands[:, 0] >= sweep) & (commands[:, 0] <= sweep + 32.)]
    if len(feedback) < 2 or len(sent) < 2:
        return {"reason": "insufficientSamples", "step": step}
    sample_hz = (len(feedback) - 1) / (feedback[-1, 0] - feedback[0, 0])
    hz = min(sample_hz, (len(sent) - 1) / (sent[-1, 0] - sent[0, 0]))
    gaps = np.diff(feedback[:, 0])
    interval = np.median(gaps)
    lost_time = np.sum(gaps[gaps > 2.5 * interval] - interval)
    max_gap = max(np.max(gaps), np.max(np.diff(sent[:, 0])))
    sampling = {"sampleHz": sample_hz, "maxGapMs": float(max_gap * 1000),
                "missingPct": float(100 * lost_time / 32), "step": step}
    if hz < 36 or max_gap > 0.24 or lost_time > .025 * 32:
        return {"reason": "samplingRate", **sampling}

    start = max(sent[0, 0], feedback[0, 0])
    stop = min(sent[-1, 0], feedback[-1, 0])
    times = np.arange(start, stop, 1 / hz)
    response = feedback[:, 2] if yaw else np.unwrap(feedback[:, 1])
    output = np.interp(times, feedback[:, 0], response)
    # Preserve the actual transmitted zero-order-held command edges.
    inputs = sent[np.searchsorted(sent[:, 0], times, side="right") - 1, 1]
    return {**frequency_metrics(times, inputs, output, yaw), **sampling}


if __name__ == "__main__":
    check = "--check" in sys.argv
    data = None if check else json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np
        from AircraftIden import FreqIdenSIMO

        output = {"ready": True} if check else assess(data)
    print(json.dumps(output, allow_nan=False))
