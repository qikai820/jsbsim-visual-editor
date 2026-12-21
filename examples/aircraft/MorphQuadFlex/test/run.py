"""Offline controlled comparison. No live transport, no inputs from the flight except bank targets."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import csv
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET
import numpy as np

HERE = Path(__file__).resolve().parent
MODEL = HERE.parent/'aircraft/MorphQuadFlex'
WINDOWS = {'level':(1,2), 'bank75':(10,15), 'bank83':(17,18.3), 'near90':(18.4,19.7), 'hold':(20,25)}
BASE = dict(FLEX=0, REACTION=0, OFFSET=0)
CASES = {
    'original':BASE,
    'rigid_balanced':dict(FLEX=0, OFFSET=0),
    'rigid_80':dict(FLEX=0),
    'flex_balanced':dict(OFFSET=0),
    'flex_40':dict(OFFSET=.04),
    'flex_60':dict(OFFSET=.06),
    'flex_80':{},
    'no_inertia':dict(INERTIA=0),
    'geometry_only':dict(REACTION=0),
    'no_noise':dict(NOISE=0),
    'no_preload':dict(PRELOAD=0),
    'stiff':dict(STIFF=2.24),
    'damped':dict(ZETA=.12),
    'low_J':dict(JFRAME=.006),
    'level_only':dict(TARGET=0),
    'positive':dict(SIGN=-1),
    'sweep90':dict(TARGET=-90),
    'sweep90_original':dict(BASE,TARGET=-90),
    'sweep90_balanced':dict(TARGET=-90,OFFSET=0),
    'sweep90_no_inertia':dict(TARGET=-90,INERTIA=0),
    'v175_balanced':dict(VOLTS=17.52,OFFSET=0),
    'v175_no_inertia':dict(VOLTS=17.52,INERTIA=0),
    'v175_geometry':dict(VOLTS=17.52,REACTION=0),
    'v175_substep':dict(VOLTS=17.52,SUBSTEPS=2),
    'v175_level':dict(VOLTS=17.52,TARGET=0),
    'v175_hil':dict(VOLTS=17.52,MOTTAU=.1,HILFILTER=1,PWM=1),
    'v175_hil_original':dict(BASE,VOLTS=17.52,MOTTAU=.1,HILFILTER=1,PWM=1),
    'pwm400':dict(PWM=1),
    'substep':dict(SUBSTEPS=2),
    'v205_original':dict(BASE, VOLTS=20.5),
    'v205_flex':dict(VOLTS=20.5),
    'v175_original':dict(BASE, VOLTS=17.52),
    'v175_flex':dict(VOLTS=17.52),
    'v175_flex_40':dict(VOLTS=17.52,OFFSET=.04),
    'v175_flex_60':dict(VOLTS=17.52,OFFSET=.06),
    'lag40_original':dict(BASE,LAG=25),
    'lag40_flex':dict(LAG=25),
    'lag20_original':dict(BASE,LAG=50),
    'lag20_flex':dict(LAG=50),
    'v175_lag40_original':dict(BASE,VOLTS=17.52,LAG=25),
    'v175_lag40_flex':dict(VOLTS=17.52,LAG=25),
    'v175_lag20_original':dict(BASE,VOLTS=17.52,LAG=50),
    'v175_lag20_flex':dict(VOLTS=17.52,LAG=50),
    'hil_original':dict(BASE, MOTTAU=.1,HILFILTER=1,PWM=1),
    'hil_flex':dict(MOTTAU=.1,HILFILTER=1,PWM=1),
}
# These are deterministic A/B runs with independent servo command noise seeds.
REPEAT = list(CASES)[:9]+[k for k in CASES if k.startswith(('lag','v175','v205','hil','sweep90_'))]+['substep','sweep90','positive','pwm400','level_only']


def prepare(root, seed=0, volts=0, steps=1, lag=12.5, sensors=False):
    """Disable networking before JSBSim opens a copy. Do not edit the loadable aircraft."""
    dst = root/'aircraft'/MODEL.name
    for name in ['systems','engine']:
        (root/name).mkdir(parents=True,exist_ok=True)
    shutil.copytree(MODEL,dst,dirs_exist_ok=True)
    path = dst/(MODEL.name+'.xml')
    model = ET.parse(path)
    air = model.getroot()
    for child in list(air):
        if child.tag in ('input','output','network_camera','mid360') or (
           not sensors and child.get('file','').startswith('Sensor')):
            air.remove(child)
    # Constant pack voltage is a sensitivity check only, no command remapping.
    if volts:
        pack = air.find('propulsion/battery')
        for tag in ['empty-voltage-v','full-voltage-v']:
            pack.find(tag).text=str(volts)
        pack.find('internal-resistance-ohm').text='0'
    model.write(path)
    actuator = dst/'BoardActuators.xml'
    text = actuator.read_text()
    for k in range(2401,2409):
        text=text.replace(f'seed="{k}"',f'seed="{k+seed*100}"')
    text=text.replace('<lag>12.5</lag>',f'<lag>{lag}</lag>')
    if steps!=1:
        # Keep the jitter generator at 100 Hz. Match the actual sample delay
        # (queue length minus one) of the original dt=2.5 ms motorized joints.
        text=text.replace('execrate="4"', f'execrate="{4*steps}"')
        text=text.replace('type="time">0.02</delay>',f'type="time">{(7*steps+1)/400/steps}</delay>')
    actuator.write_text(text)
    return root


def peak(t,signal):
    """Largest peak of a detrended Hann-windowed record (Hz)."""
    w=np.hanning(len(t))
    y=signal-np.polyval(np.polyfit(t-t[0],signal,1),t-t[0])
    n=max(8192,len(y))
    psd=abs(np.fft.rfft(w*y,n))**2*2/(400*(w@w))
    freq=np.fft.rfftfreq(n,1/400)
    sel=(freq>=.7)&(freq<=30)
    band=(freq>=2.5)&(freq<=6)
    return freq[sel][np.argmax(psd[sel])], float(np.sqrt(psd[band].sum()*400/n))


def measures(d):
    t=d['t']
    rms=lambda x: np.sqrt(np.mean(x*x))
    out=dict(end_s=t[-1],completed=int(len(t)==10000))
    # First 0.5 s window with large detrended p. Require 0.25 s of persistence.
    # This descriptive screen is independent of roll target and of p_error.
    s=d['p']
    width=200
    mov=lambda x:np.convolve(x,np.ones(width)/width,mode='valid')
    high=(mov(s*s)-mov(s)**2)>15**2
    hits=np.where(np.convolve(high.astype(int),np.ones(100),mode='valid')==100)[0] if len(high)>=100 else []
    if len(hits):
        k=hits[0]+width//2
        out.update(onset_s=t[k],onset_target_deg=d['bank'][k],onset_roll_deg=d['roll'][k])
    for name,(lo,hi) in WINDOWS.items():
        if t[-1]<hi-.00251:continue
        sel=(t>=lo)&(t<hi)
        p=d['p'][sel]
        e=d['p_error'][sel]
        f,band=peak(t[sel],p)
        qf,_=peak(t[sel],d['q'][sel])
        window=dict(roll=np.median(d['roll'][sel]),error=rms(e),p_peak=np.max(abs(p)),p_hz=f,
                    p_2p5_6hz=band,q_hz=qf,volts=np.median(d['volts'][sel]),l_rms=rms(d['l_react'][sel]))
        for field in ('bend_mm','twist_deg'):
            window[field]=max(np.max(abs(d[field+str(i)][sel])) for i in range(1,5))
        out.update({f'{name}_{k}':v for k,v in window.items()})
    return out


def run_case(work, name, seed, opts, keep):
    model = work/f"sim-{seed}-{opts.get('VOLTS',0)}-{opts.get('SUBSTEPS',1)}-{opts.get('LAG',12.5)}"
    env={'JSBSIM_DEBUG':'0', **{k:str(v) for k,v in opts.items()}}
    result=subprocess.run([work/'loop', model, HERE/'bank63.dat'],
                          env=env, stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    if result.returncode:
        raise RuntimeError(f'{name} exited {result.returncode}: '+result.stderr.decode()[-1500:])
    lines=result.stdout.splitlines()
    arr=np.loadtxt(lines[1:],delimiter=',')
    if len(arr)<400 or not np.isfinite(arr).all():
        raise ValueError(name)
    dat=dict(zip(lines[0].decode().split(','),arr.T))
    for i in range(1,5):
        a=dat['alpha_eff'+str(i)]
        u=dat['bend_mm'+str(i)]
        assert np.max(abs(a-dat['alpha'+str(i)]-dat['twist_deg'+str(i)]))<5e-5
        assert np.max(abs(dat['z_in'+str(i)]*25.4-27.5+u*np.cos(np.deg2rad(a))))<1e-4
    if not seed or keep:
        path=work/f'{name}-{seed}.csv'
        path.write_bytes(result.stdout)
    return dict(case=name,seed=seed,**measures(dat))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('workdir',type=Path)
    p.add_argument('--seeds',type=int,default=8)
    p.add_argument('--jobs',type=int,default=4)
    p.add_argument('--keep',action='store_true')
    p.add_argument('--only',nargs='+',choices=list(CASES),help='Restrict the comparison to specified scenarios')
    args=p.parse_args()
    work=args.workdir.resolve()
    if args.seeds < 1 or args.jobs < 1:
        p.error('seeds and jobs must be positive')
    chosen = args.only or list(CASES)
    plan=[(name,i,CASES[name]) for name in chosen for i in range(args.seeds if name in REPEAT else 1)]
    for seed,volts,steps,lag in sorted({(i,o.get('VOLTS',0),o.get('SUBSTEPS',1),o.get('LAG',12.5)) for _,i,o in plan}):
        prepare(work/f'sim-{seed}-{volts}-{steps}-{lag}',seed,volts,steps,lag)
    with ThreadPoolExecutor(args.jobs) as pool:
        tasks=[pool.submit(run_case,work,name,i,o,args.keep)for name,i,o in plan]
        rows=[t.result()for t in tasks]
    keys=list(dict.fromkeys(k for row in rows for k in row))
    with (work/'summary.csv').open('w') as fp:
        writer=csv.DictWriter(fp,fieldnames=keys)
        writer.writeheader()
        writer.writerows(rows)
    print('case runs completed onset_roll_deg bank75_err bank83_err near90_err p_2.5_6hz hold_err')
    for name in chosen:
        subset=[r for r in rows if r['case']==name]
        values=lambda k:[r[k]for r in subset if k in r]
        print(name,len(subset),sum(values('completed')),
              *[round(float(np.median(values(k))),2)if values(k)else '-'for k in
                ('onset_roll_deg','bank75_error','bank83_error','near90_error','near90_p_2p5_6hz','hold_error')])


if __name__=='__main__':
    main()
