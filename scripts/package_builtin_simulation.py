#!/usr/bin/env python3
"""Prepare a relocatable, offline JSBSim Realtime/PX4 payload from existing Linux builds."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from zipfile import ZipFile

EDITOR = Path(__file__).resolve().parents[1]

def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target, follow_symlinks=True)

def install_default_scene(aviation):
    # Exported by tests/scene-library-ui.mjs from the actual flight scene.
    scene = 'pucheng-two-blades-slam'
    doc = EDITOR/'client/public/scenery/scene-library'/f'{scene}.scene.json'
    with ZipFile(EDITOR/'packaging'/f'{scene}.zip') as archive:
        if hashlib.sha256(doc.read_bytes()).hexdigest() != archive.read('source.sha256').decode():
            raise ValueError('Pucheng scene changed: regenerate the sensor archive with tests/scene-library-ui.mjs')
        manifest = json.loads(archive.read('manifest.json'))
        point = json.loads(archive.read('spawn.json'))
        bundle, revision = manifest['bundle'], manifest['revision']
        if manifest['id'] != scene or not re.fullmatch('[a-f0-9]{24}', bundle):
            raise ValueError('Unexpected default scene manifest')
        target = aviation/'scenes'/scene/bundle
        target.mkdir(parents=True, exist_ok=True)
        for file, key in [('scene.collision', 'collisionSha256'), (f'{revision:08x}.glb', 'cameraSha256')]:
            data = archive.read(file)
            if hashlib.sha256(data).hexdigest() != manifest[key]:
                raise ValueError(f'Invalid default scene asset: {file}')
            (target/file).write_bytes(data)
        (target/'manifest.json').write_bytes(archive.read('manifest.json'))
        selected = aviation/'scenes/selected'
        selected.mkdir(parents=True, exist_ok=True)
        (selected/'F210.ref').write_text(
            f"JSBSCENEREF1 {scene} {bundle} {revision} {point['latitude']:.10f} "
            f"{point['longitude']:.10f} {point['elevation']:.5f} {point['yaw']:.5f}\n")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=EDITOR.parent/'jsbsim_realtime')
    parser.add_argument('--px4-build', type=Path, default=os.environ.get('JSBSIM_PX4_BUILD'))
    parser.add_argument('--output', type=Path, default=EDITOR/'src-tauri/resources/builtin-simulation')
    parser.add_argument('--mujoco-library', type=Path, default=os.environ.get('JVE_MUJOCO_LIBRARY'),
                        help='Official MuJoCo 4.2.0 shared library for compiling JVE projects')
    args = parser.parse_args()
    if sys.platform != 'linux' or platform.machine() != 'x86_64':
        parser.error('the built-in simulation payload currently targets x86-64 Linux')
    # A developer updating just JSBSim can reuse the last packaged SITL.
    # Explicit build paths are never silently substituted.
    previous_px4 = None
    if args.px4_build is None:
        args.px4_build = EDITOR.parent/'build/px4_sitl_default'
        if not (args.px4_build/'bin/px4').is_file() and (args.output/'manifest.json').is_file():
            previous_px4 = json.loads((args.output/'manifest.json').read_text())
            args.px4_build = args.output/'px4'
            print('Reusing packaged PX4 SITL from', previous_px4['id'])
    # The workshop needs combined dynamics. Keep legacy-only builds available
    # on development machines which do not have the optional MuJoCo SDK.
    physics = args.project/'build/pc-mujoco'
    with_mujoco = ((physics/'bin/jsbsim_realtime').is_file()
                   and (physics/'CMakeCache.txt').is_file()
                   and 'JSBSIM_ENABLE_MUJOCO:BOOL=ON' in (physics/'CMakeCache.txt').read_text())
    native = (physics if with_mujoco else args.project/'build/x86_64')/'bin/jsbsim_realtime'
    if not with_mujoco:
        print('Warning: workshop simulation requires a PC build with JSBSIM_ENABLE_MUJOCO=ON')
    aviation = args.project/'data/aviation'
    f210 = aviation/'aircraft/F210'
    for required in (native, args.px4_build/'bin/px4', args.px4_build/'etc/init.d-posix/rcS',
                     aviation/'scripts/F210_lan.xml', aviation/'config/models/F210.json',
                     f210/'F210.xml', f210/'px4.params.json', f210/'mid360.csv'):
        if not required.is_file(): parser.error(f'missing build input: {required}')
    # Refresh the chosen build and verify the actual executable, not only its cache.
    if (native.parents[1]/'CMakeCache.txt').is_file():
        subprocess.run(['cmake','--build',str(native.parents[1]),'--target','jsbsim_realtime','--parallel','6'], check=True)
    features = json.loads(subprocess.check_output([native, '--capabilities'], timeout=10))
    if (features.get('engine') != 'jsbsim_realtime' or features.get('desktop') != 1
            or not all(features.get(key) for key in ('hil_interfaces','scene_library','mid360','network_camera','mcap'))
            or (with_mujoco and not features.get('mujoco'))):
        parser.error('incompatible JSBSim Realtime build: '+str(features))
    # Keep the staged directory separate until all dependencies have been collected.
    args.output.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='.builtin-simulation-', dir=args.output.parent))
    try:
        copy(native, work/'bin/jsbsim_realtime')
        if with_mujoco:
            compiler = args.mujoco_library
            if compiler is None:
                import importlib.util
                spec = importlib.util.find_spec('mujoco')
                compiler = (Path(spec.origin).parent if spec else args.output/'lib')/'libmujoco.so.4.2.0'
            if not compiler.is_file():
                parser.error('Provide --mujoco-library or install mujoco==4.2.0 in the build environment')
            import ctypes
            if ctypes.CDLL(str(compiler.resolve())).mj_version() != 4002000:
                parser.error('JVE and the embedded runtime require MuJoCo 4.2.0')
            copy(compiler, work/'lib/libmujoco.so.4.2.0')
            copy(args.project/'libs/mujoco/upstream/LICENSE',work/'licenses/MuJoCo-LICENSE')
            copy(args.project/'libs/mujoco/libccd/BSD-LICENSE',work/'licenses/libccd-LICENSE')
        copy(args.px4_build/'bin/px4', work/'px4/bin/px4')
        copy(args.px4_build/'bin/px4-alias.sh', work/'px4/bin/px4-alias.sh')
        shutil.copytree(args.px4_build/'etc', work/'px4/etc', symlinks=False)
        services = args.project/'boards/pc/x86_64/services'
        shutil.copytree(services, work/'project/boards/pc/x86_64/services', ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
        shutil.copytree(aviation, work/'project/data/aviation', symlinks=False)
        install_default_scene(work/'project/data/aviation')
        if previous_px4:
            copy(args.output/'licenses/PX4-LICENSE', work/'licenses/PX4-LICENSE')
        shutil.copytree(args.project/'Tools/sensor_viewer', work/'sensor_viewer', ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
        # Match the F450 body geometry and its motor order; only edit the payload.
        frame = work/'px4/etc/init.d-posix/airframes/3010_jsbsim_quadrotor_x'
        lines = ['#!/bin/sh', '. ${R}etc/init.d/rc.mc_defaults', 'param set CA_AIRFRAME 0', 'param set CA_ROTOR_COUNT 4']
        for index,(x,y,km) in enumerate(((.1651,.1651,.05),(-.1651,-.1651,.05),(.1651,-.1651,-.05),(-.1651,.1651,-.05))):
            for key,value in (('PX',x),('PY',y),('KM',km)):
                lines.append(f'param set CA_ROTOR{index}_{key} {value}')
            lines.append(f'param set PWM_MAIN_FUNC{index+1} {101+index}')
        frame.write_text('\n'.join(lines)+'\n')
        rc = work/'px4/etc/init.d-posix/rcS'
        if '# Desktop toolbox telemetry' not in rc.read_text():
            rc.write_text(rc.read_text()+'\n# Desktop toolbox telemetry and command return path.\nmavlink start -x -u 18573 -o 14553 -t 127.0.0.1 -m onboard -r 1000000\n')
        # No system Python installation or third-party Python packages are needed at runtime.
        pyver = f'python{sys.version_info.major}.{sys.version_info.minor}'
        copy(Path(sys.executable).resolve(), work/'python/bin'/pyver)
        stdlib = Path(sysconfig.get_path('stdlib'))
        ignored = shutil.ignore_patterns('__pycache__','*.pyc','site-packages','dist-packages','test','tests','idlelib','tkinter','ensurepip','_test*','_tkinter*')
        shutil.copytree(stdlib, work/'python/lib'/pyver, ignore=ignored, symlinks=False)
        # A few installations keep extension modules outside the standard library directory.
        dynload = Path(sysconfig.get_config_var('DESTSHARED') or stdlib/'lib-dynload')
        if dynload.is_dir() and not (work/'python/lib'/pyver/'lib-dynload').exists():
            shutil.copytree(dynload, work/'python/lib'/pyver/'lib-dynload', ignore=ignored)
        executables = [work/'bin/jsbsim_realtime', work/'px4/bin/px4', work/'python/bin'/pyver]
        for exe in executables:
            subprocess.run(['strip','--strip-unneeded',str(exe)],check=True)
            exe.chmod(0o755)
        # Copy non-glibc shared dependencies, including liblz4 and Python extension dependencies.
        queue = executables + list((work/'python').rglob('*.so'))
        if with_mujoco:
            queue.append(work/'lib/libmujoco.so.4.2.0')
        seen = set()
        while queue:
            path = queue.pop()
            if path in seen: continue
            seen.add(path)
            output = subprocess.run(['ldd',str(path)],capture_output=True,text=True)
            if 'not found' in output.stdout: raise RuntimeError(f'unresolved library for {path}: {output.stdout}')
            for name,raw in re.findall(r'^\s*(\S+) => (/\S+)',output.stdout,re.M):
                if re.fullmatch(r'lib(c|m|dl|pthread|rt|resolv|util)\.so\..*',name): continue
                dest = work/'lib'/name
                if not dest.exists(): copy(Path(raw),dest); queue.append(dest)
        cache = '' if previous_px4 else (args.px4_build/'CMakeCache.txt').read_text()
        source_match = re.search(r'^PX4_SOURCE_DIR:[^=]+=(.*)$',cache,re.M)
        px4_source = Path(source_match[1]) if source_match else args.px4_build.parent.parent
        for source,name in ((args.project/'COPYING','JSBSim-COPYING'),
                            (px4_source/'LICENSE','PX4-LICENSE'),
                            (Path('/usr/share/doc/python3.12/copyright'),'Python-copyright'),
                            (Path('/usr/share/doc/libstdc++6/copyright'),'libstdc++-copyright'),
                            (Path('/usr/share/doc/liblz4-1/copyright'),'liblz4-copyright')):
            if source.is_file(): copy(source,work/'licenses'/name)
        commands = previous_px4['px4Commands'] if previous_px4 else sorted(p.name for p in (args.px4_build/'bin').iterdir() if p.name.startswith('px4-') and p.name!='px4-alias.sh')
        if 'px4-simulator_mavlink' not in commands:
            raise RuntimeError('bundled PX4 needs simulator_mavlink for lockstep software simulation')
        # 4001 is also the airframe used by F210. A PX4 built without the
        # Gazebo bridge has PWM_MAIN, but no SIM_GZ_* parameters. Translate
        # the motor defaults only in the staged copy, before hashing it.
        x500 = work/'px4/etc/init.d-posix/airframes/4001_gz_x500'
        if x500.is_file() and 'px4-gz_bridge' not in commands:
            script = x500.read_text().replace('param set-default SIM_GZ_EC_FUNC', 'param set-default PWM_MAIN_FUNC')
            x500.write_text(''.join(line for line in script.splitlines(True)
                                    if not line.lstrip().startswith('param set-default SIM_GZ_')))
        digest = hashlib.sha256()
        digest.update(json.dumps([commands, features],sort_keys=True).encode())
        for file in sorted(p for p in work.rglob('*') if p.is_file()):
            digest.update(file.relative_to(work).as_posix().encode())
            digest.update(file.read_bytes())
        manifest = {'schema':1,'id':digest.hexdigest()[:20],'target':'x86_64-linux','name':'JSBSim Realtime','features':features,
                    'model':'F210','script':'F210_lan.xml','airframe':4001,'python':f'python/bin/{pyver}',
                    'px4Commands':commands,'hilHost':'127.0.0.1','px4HilPort':14561,'modelHilPort':14560}
        (work/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
        # Validate the embedded interpreter before publishing the payload.
        env = dict(os.environ, PYTHONHOME=str(work/'python'), PYTHONNOUSERSITE='1', PYTHONDONTWRITEBYTECODE='1', LD_LIBRARY_PATH=str(work/'lib'))
        env.pop('PYTHONPATH',None)
        subprocess.run([str(work/manifest['python']),'-S','-c','import socket, socketserver, threading, subprocess, json, fcntl, xml.etree.ElementTree; print("Embedded Python OK")'],env=env,check=True)
        probe = json.loads(subprocess.check_output([work/'bin/jsbsim_realtime','--capabilities'],env=env,timeout=10))
        if features != probe:
            raise RuntimeError('staged JSBSim capabilities do not match the selected build')
        copy(EDITOR/'src-tauri/resources/builtin-simulation/README.md',work/'README.md')
        previous = args.output.with_name(args.output.name+'.previous')
        if previous.exists(): shutil.rmtree(previous)
        if args.output.exists(): args.output.rename(previous)
        try: work.rename(args.output)
        except BaseException:
            if previous.exists(): previous.rename(args.output)
            raise
        if previous.exists(): shutil.rmtree(previous)
        size = sum(p.stat().st_size for p in args.output.rglob('*') if p.is_file())
        print(f'Built-in simulation prepared: {args.output} ({size/1048576:.1f} MiB, {manifest["id"]})')
    finally:
        if work.exists(): shutil.rmtree(work)

if __name__ == '__main__': main()
