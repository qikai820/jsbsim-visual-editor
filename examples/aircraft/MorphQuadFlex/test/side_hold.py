"""Fully offline MorphQuadFlex hold and braking tests with the PX4 controller cores."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
from pathlib import Path
import subprocess

import numpy as np
from run import HERE, prepare


def oscillation(p):
    """Same screen as run.measures at 400 Hz, applied only to a specified interval."""
    if len(p) < 300:
        return np.nan, False
    def mean(x):
        return np.convolve(x, np.ones(200) / 200, 'valid')
    std = np.sqrt(np.maximum(mean(p*p) - mean(p)**2, 0))
    triggered = (np.convolve((std > 15).astype(int), np.ones(100), 'valid') >= 100).any()
    return std.max(), bool(triggered)


def measure(d, duration, start):
    t = d['t']
    pos = np.hypot(d['px'] - d['north_sp'], d['py'] - d['east_sp'])
    roll = abs(d['roll_est'] - d['bank'])
    peak, burst = oscillation(d['p'][t >= 12])
    info = dict(end_s=t[-1], complete=len(t) == duration * 400,
                east_end_m=d['py'][-1], side_std_peak_dps=peak, side_burst=burst)
    if not info['complete']:
        return dict(info, hold_ok=False)
    k = t >= start
    for field in ('north_sp', 'east_sp'):
        if np.ptp(d[field][k]) > 1e-4 or not np.all(d['xy_hold'][k]):
            raise ValueError('The hold window must have a fixed N/E position target')
    std, hit = oscillation(d['p'][k])
    info.update(xy_peak_m=max(pos[k]), xy_end_m=pos[-1], last20_peak_m=max(pos[t >= duration-20]),
                roll_peak_deg=max(roll[k]), pitch_peak_deg=max(abs(d['pitch'][k])),
                rate_rms_dps=np.sqrt(np.mean(d['p'][k]**2)), hold_std_peak_dps=std, hold_burst=hit,
                side_roll_peak_deg=max(roll[t >= 12]), side_pitch_peak_deg=max(abs(d['pitch'][t >= 12])),
                raw_rate_rms_dps=np.sqrt(np.mean(d['p_raw'][k]**2)))
    info['hold_ok'] = (not hit and info['xy_peak_m'] < .5 and info['roll_peak_deg'] < 2
                       and info['pitch_peak_deg'] < 2)
    return info


def run(case):
    work, track, roll, trim, seed, volts, keep = case
    name = 'track' if track else 'step'
    duration = 128 if track else 75
    start = 79.68 if track else 55
    env = dict(JSBSIM_DEBUG=0, TARGET=roll, SIDE=1, HOVER=.5, MOTTAU=.1, SIDETAU=.035,
               XYNOTCH=0, PWM=1, ROLL_TRIM=trim, DURATION=duration, STOP_DISTANCE=130)
    if track:
        env['XY_TRACK'] = track
    else:
        env['MOVE_E'] = 6
    result = subprocess.run([work/'loop', work/f'side-{seed}-{volts}', HERE/'bank63.dat'],
                            env={k: str(v) for k, v in env.items()}, stdout=subprocess.PIPE, check=True)
    header, *rows = result.stdout.splitlines()
    arr = np.loadtxt(rows, delimiter=',', ndmin=2)
    if not len(arr) or not np.isfinite(arr).all():
        raise ValueError('Missing or non-finite simulation data')
    data = dict(zip(header.decode().split(','), arr.T))
    if keep:
        np.savez(work/f'{name}_{roll}_{trim}_{seed}_{volts}.npz', **data)
    return dict(case=name, roll_deg=roll, trim_deg=trim, seed=seed, fixed_v=volts,
                hold_start_s=start, **measure(data, duration, start))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path, help='directory with the offline loop built by build.py')
    p.add_argument('--track', type=Path, help='optional 114 s XY command file ending with a 48.32 s hold')
    p.add_argument('--seeds', type=int, default=2)
    p.add_argument('--jobs', type=int, default=4)
    p.add_argument('--keep', action='store_true', help='save all 400 Hz data as NPZ')
    args = p.parse_args()
    work = args.work.resolve()
    if args.seeds < 1 or args.jobs < 1:
        p.error('seeds and jobs must be positive')
    plan = []
    for seed in range(args.seeds):
        for volts in (0, 20.5):
            prepare(work/f'side-{seed}-{volts}', seed, volts)
            for roll in (83, 90, -90):
                for trim in (0, 4):
                    plan.append((work, None, roll, trim, seed, volts, args.keep))
            if args.track:
                for roll in (82.73, 90, -90):
                    plan.append((work, args.track.resolve(), roll, 4, seed, volts, args.keep))
    with ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(run, plan))
    with (work/'side_hold.csv').open('w', newline='') as fp:
        writer = csv.DictWriter(fp, fieldnames=list(dict.fromkeys(k for row in results for k in row)))
        writer.writeheader()
        writer.writerows(results)
    for name in ('step', 'track'):
        group = [r for r in results if r['case'] == name]
        if group:
            print(name, len(group), 'runs,', sum(r['complete'] for r in group), 'completed,',
                  sum(r['hold_ok'] for r in group), 'holds passed,',
                  sum(r['side_burst'] for r in group), 'bursts since reaching target bank')
    return int(any(not r['hold_ok'] or r['side_burst'] for r in results))


if __name__ == '__main__':
    raise SystemExit(main())
