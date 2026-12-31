"""Loopback probe for the packaged_f210_local_session Rust integration test."""
from contextlib import closing
import binascii
import ftplib
import hashlib
import io
import json
import math
import os
from pathlib import Path
import socket
import struct
import sys
import threading
import time

sys.path.insert(0, sys.argv[1])
import sources

host = '127.0.0.1'
lidar_ip = '127.0.0.2'
rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
rx.bind((host, int(sys.argv[2])))
rx.settimeout(.3)
sim = (host, int(sys.argv[3]))


def command(code, payload=b''):
    rx.sendto(b'VCMD' + bytes([code]) + payload, sim)


def wait(predicate):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            data, sender = rx.recvfrom(2048)
        except socket.timeout:
            command(7)
            continue
        if sender != sim:
            continue
        msg = json.loads(data)
        if msg.get('load_state') == 'failed':
            raise AssertionError(msg)
        if predicate(msg):
            return msg
    raise AssertionError('timed out waiting for simulation')


def upload_scene(directory, spawn):
    manifest = json.loads((directory / 'manifest.json').read_text())
    key, version, rev = manifest['id'], manifest['bundle'], manifest['revision']
    with ftplib.FTP(timeout=10) as ftp:
        ftp.connect(host, 2121)
        ftp.login(os.environ.get('NUTTX_FTP_USER', 'root'), os.environ.get('NUTTX_FTP_PASSWORD', 'abc123'))
        ftp.cwd('/jsbsim/scenes')
        for folder in [key, version]:
            if folder not in ftp.nlst():
                ftp.mkd(folder)
            ftp.cwd(folder)
        for name, digest in [('scene.collision','collisionSha256'), (f'{rev:08x}.glb','cameraSha256'), ('manifest.json',None)]:
            blob = (directory / name).read_bytes()
            if digest:
                assert hashlib.sha256(blob).hexdigest() == manifest[digest]
            ftp.storbinary('STOR ' + name, io.BytesIO(blob))
        ftp.cwd('/jsbsim/scenes')
        if 'selected' not in ftp.nlst():
            ftp.mkd('selected')
        ref = f'JSBSCENEREF1 {key} {version} {rev}'
        if spawn:
            ref += (f" {spawn['latitude']:.10f} {spawn['longitude']:.10f}"
                    f" {spawn['elevation']:.5f} {spawn['yaw']:.5f}")
        ftp.storbinary('STOR selected/F210.ref', io.BytesIO((ref + '\n').encode()))
    return rev


def measure(request, revision, seconds, spawn=None):
    command(5, b'F210\x00XD' + struct.pack('<I', request))
    report = wait(lambda p: p.get('request_id') == request and p.get('load_state') == 'ready')
    print('scene', report['scene'], flush=True)
    assert report['scene']['revision'] == revision and report['scene']['lidar'] == 'ready'
    if request == 7001:
        assert report['scene']['id'] == 'pucheng-two-blades-slam'
        assert report['scene']['bundle'] == 'bb2854ba95cee1a7130a85bf'
        assert report['scene']['camera'] == 'ready'
    pose = wait(lambda p: p.get('model') == 'F210' and p.get('timestamp', 0) > .5)
    print('position', [pose[k] for k in ['latitude_deg','longitude_deg','altitude_m','roll_deg','pitch_deg']], flush=True)
    if spawn:
        assert abs(pose['latitude_deg'] - spawn['latitude']) < 1e-5
        assert abs(pose['longitude_deg'] - spawn['longitude']) < 1e-5
        assert abs(pose['altitude_m'] - spawn['elevation']) < 1
    packet_stamps = []
    decode = sources.unpack_points

    def timestamped(packet):
        parsed = decode(packet)
        if parsed:
            packet_stamps.append(struct.unpack_from('<Q', packet, 28)[0])
        return parsed

    sources.unpack_points = timestamped
    stop = threading.Event()
    viewer = sources.Lidar(lidar_ip,host,stop)
    thread = threading.Thread(target=viewer.run,daemon=True)
    thread.start()
    try:
        with closing(socket.socket(socket.AF_INET,socket.SOCK_DGRAM)) as ctl, closing(socket.socket(socket.AF_INET,socket.SOCK_DGRAM)) as imu:
            ctl.bind((host,0))
            ctl.connect((lidar_ip,56100))
            imu.bind((host,0))
            imu.settimeout(2)
            time.sleep(.5)
            assert viewer.status()['rays'] > 0, viewer.status()
            settings=struct.pack('<HHHH4sHHHHB',2,0,7,8,socket.inet_aton(host),imu.getsockname()[1],56400,0x1c,1,1)
            assert sources.livox_command(ctl,0x0100,settings) == bytes(3)
            # The sensor invalidates its buffered packets on destination changes.
            # Sample one stable subscription after both receivers are configured.
            for _ in range(250):
                imu.recvfrom(1400)
            packet_stamps.clear()
            stamps, samples = [], []
            for n in range(seconds*200):
                raw,sender = imu.recvfrom(1400)
                assert sender == (lidar_ip,56400) and len(raw) == 60 and raw[10] == 0
                assert binascii.crc32(raw[28:]) == struct.unpack_from('<I',raw,24)[0]
                assert all(map(math.isfinite,struct.unpack_from('<6f',raw,36)))
                stamps.append(struct.unpack_from('<Q',raw,28)[0])
                if (n+1)%200 == 0:
                    command(7)
                    status = viewer.status()
                    samples.append([status['rays'],status['echoes']])
            rate = (len(stamps)-1)*1e9/(stamps[-1]-stamps[0])
            gaps = sum(b-a != 5000000 for a,b in zip(stamps,stamps[1:]))
            print(json.dumps(dict(seconds=seconds,rays_echoes=samples,imu_samples=len(stamps),imu_hz=round(rate,2),imu_gaps=gaps)),flush=True)
            assert 195 < rate < 201 and min(x[0] for x in samples) > 180000 and min(x[1] for x in samples) > 1000
            count, points = viewer.view(100)
            assert count > 0 and len(points) >= 12
            assert all(math.isfinite(x) and abs(x) <= 40.1 for p in struct.iter_unpack('<fff',points) for x in p)
            ticks = list(packet_stamps)
            discontinuities = sum(b-a != 480000 for a,b in zip(ticks,ticks[1:]))
            print('point packets',len(ticks),'timestamp gaps',discontinuities,'100ms valid echoes',count,flush=True)
            assert ticks and len(ticks) >= seconds * 1950
            if 'JSBSIM_TEST_OUTPUT' in os.environ:
                path = Path(os.environ['JSBSIM_TEST_OUTPUT']) / f'F210-{revision}.ply'
                header = f'ply\nformat binary_little_endian 1.0\nelement vertex {len(points)//12}\nproperty float x\nproperty float y\nproperty float z\nend_header\n'
                with path.open('xb') as out:
                    out.write(header.encode('ascii'))
                    out.write(points)
    finally:
        stop.set()
        thread.join(2)
        sources.unpack_points = decode
    command(7)
    end = wait(lambda p: p.get('model') == 'F210' and p.get('timestamp',0) >= seconds)
    print('final position', [end[k] for k in ['latitude_deg','longitude_deg','altitude_m','roll_deg','pitch_deg']],flush=True)
    assert abs(end['altitude_m']-pose['altitude_m']) < 0.1
    fc = wait(lambda p: p.get('kind') == 'flight_controller' and p.get('network_connected') and p.get('actuator_rate_hz',0)>20)
    print('F210 SITL actuator Hz', round(fc['actuator_rate_hz'],2), 'armed', fc['armed'], flush=True)
    assert not fc['armed']
    command(2)
    wait(lambda p: p.get('kind') == 'control_ack' and p.get('state') == 'stopped')


if 'JSBSIM_TEST_SCENE' in os.environ:
    seconds = int(os.environ.get('JSBSIM_TEST_SECONDS','10'))
    assert 3 <= seconds <= 120
    directory = Path(os.environ['JSBSIM_TEST_SCENE'])
    point = directory / 'spawn.json'
    spawn = json.loads(point.read_text()) if point.exists() else None
    measure(7002, upload_scene(directory, spawn), seconds, spawn)
else:
    measure(7001, 570454143, int(os.environ.get('JSBSIM_TEST_SECONDS', '5')),
            dict(latitude=34.0718902, longitude=108.99726267, elevation=582.569992853234))
