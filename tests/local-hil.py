"""F210 HIL integration test. All peers are isolated, disarmed and local."""
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
import pty
import select
import socket
import sys
import threading
import time
import tty
from pymavlink.dialects.v20 import common as mav

mode, packet, telem, control, tty_link, viewer_path = sys.argv[1:]
sys.path.insert(0, viewer_path)
import sources

def udp(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(('127.0.0.1', int(port)))
    return s

rx = udp(telem)
sim = ('127.0.0.1', int(control))
master, slave = pty.openpty()
tty.setraw(slave)
if mode == 'USB':
    Path(tty_link).symlink_to(os.ttyname(slave))
data = bytes.fromhex(packet)
rx.settimeout(.25)
def wait(check):
    until = time.monotonic()+10
    while time.monotonic()<until:
        try:
            raw, sender = rx.recvfrom(4096)
        except socket.timeout:
            rx.sendto(b'VCMD\x07',sim)
            continue
        if sender != sim:
            continue
        msg = json.loads(raw)
        if mode != 'missing' and msg.get('load_state') == 'failed':
            raise AssertionError(msg)
        if check(msg):
            return msg
    raise AssertionError('timeout waiting for '+mode)

# The packaged SITL must actually have released its MAVLink port.
if mode != 'SITL':
    with udp(14561):
        pass
sensor,gps = udp(17461),udp(17462)
# simulator_mavlink returns actuator data. The regular PX4 heartbeat is on
# the existing onboard/toolbox link, separate from the lockstep socket.
toolbox = udp(14553) if mode == 'SITL' else None
toolbox_parser = mav.MAVLink(None)
toolbox_heartbeats = 0
readers = [master, rx, sensor, gps] + ([toolbox] if toolbox else [])
rx.sendto(data, sim)
load = wait(lambda p: p.get('request_id') == int.from_bytes(data[-4:],'little')
            and p.get('load_state') in ('ready','failed'))
if mode == 'missing':
    assert load['load_state']=='failed' and 'ttyACM30' in load['message'],load
    print('PASS missing ACM30 rejected',load['message'],flush=True)
    sys.exit(0)
assert load['scene']['lidar']=='ready',load
pose=wait(lambda p:p.get('model')=='F210' and p.get('timestamp',0)>.25)
stop=threading.Event()
lidar=sources.Lidar('127.0.0.2','127.0.0.1',stop)
thread=threading.Thread(target=lidar.run,daemon=True)
thread.start()
parsers={s:mav.MAVLink(None) for s in (sensor,gps,master)}
writer=mav.MAVLink(None,srcSystem=1,srcComponent=1)
counts=defaultdict(Counter)
stamps=[]
gps_stamps=[]
last_fc={}
start=time.monotonic()
next_control=next_hb=next_ping=start
while time.monotonic()-start<(9 if mode=='SITL' else 2.5):
    now=time.monotonic()
    if now>=next_ping:
        rx.sendto(b'VCMD\x07',sim)
        next_ping=now+.5
    if mode!='SITL' and now>=next_control:
        frames=[]
        if now>=next_hb:
            frames.append(mav.MAVLink_heartbeat_message(mav.MAV_TYPE_QUADROTOR,mav.MAV_AUTOPILOT_PX4,32,0,mav.MAV_STATE_STANDBY,3))
            next_hb=now+.3
        frames.append(mav.MAVLink_hil_actuator_controls_message(int(now*1e6),[0.]*16,0,0))
        for frame in frames:
            buf=frame.pack(writer)
            writer.seq=(writer.seq+1)%256
            if mode=='USB':
                os.write(master,buf)
            else:
                sensor.sendto(buf,('127.0.0.1',17460))
        next_control=now+.01
    for channel in select.select(readers,[],[],.005)[0]:
        if channel == toolbox:
            buf, sender = toolbox.recvfrom(65536)
            if sender != ('127.0.0.1',18573):
                continue
            for msg in toolbox_parser.parse_buffer(buf) or []:
                if msg.get_type() == 'HEARTBEAT' and msg.autopilot == mav.MAV_AUTOPILOT_PX4:
                    assert not (msg.base_mode & mav.MAV_MODE_FLAG_SAFETY_ARMED)
                    toolbox_heartbeats += 1
            continue
        if channel==rx:
            buf,sender=rx.recvfrom(4096)
            assert sender==sim
            msg=json.loads(buf)
            if msg.get('kind')=='flight_controller':
                last_fc=msg
            continue
        if channel==master:
            raw=os.read(master,65536)
            label='ACM31'
        else:
            raw,address=channel.recvfrom(65536)
            assert address==('127.0.0.1',17460),address
            label='sensor' if channel==sensor else 'gps'
        for msg in parsers[channel].parse_buffer(raw) or []:
            counts[label][msg.get_type()]+=1
            if msg.get_type()=='HIL_SENSOR':
                stamps.append(msg.time_usec)
            if msg.get_type()=='HIL_GPS':
                gps_stamps.append(msg.time_usec)
rate=(len(stamps)-1)*1e6/(stamps[-1]-stamps[0]) if len(stamps)>1 else 0
status=lidar.status()
stop.set()
thread.join(2)
if mode!='SITL':
    gps_rate=(len(gps_stamps)-1)*1e6/(gps_stamps[-1]-gps_stamps[0]) if len(gps_stamps)>1 else 0
    print(mode,'MAVLink',dict(counts),'sensor Hz',round(rate,2),'GPS Hz',round(gps_rate,2),flush=True)
    assert 9<gps_rate<11
print(mode,'MID360 echoes/s',status['echoes'],
      'FC', {k:last_fc.get(k) for k in ('network_configured','network_connected','network_local_port','device_path','heartbeat_alive','actuator_rate_hz','armed')},flush=True)
assert status['echoes']>1000 and status['rays']>170000,status
assert not last_fc['armed'] and (mode=='SITL' or last_fc['heartbeat_alive']),last_fc
if mode=='SITL':
    assert last_fc['network_connected'] and last_fc['network_local_port']==14560 and not counts
    print('SITL toolbox 18573 -> 14553 PX4 disarmed heartbeats',toolbox_heartbeats,flush=True)
    assert toolbox_heartbeats >= 3
    assert 235 < last_fc['actuator_rate_hz'] < 265 and last_fc['actuator_frames'] > 1000
else:
    assert 245<rate<255
    assert stamps[0] > 0 and gps_stamps[0] > 0
    assert all(b>a for a,b in zip(stamps,stamps[1:]))
    assert all(b>a for a,b in zip(gps_stamps,gps_stamps[1:]))
    if mode=='USB':
        assert last_fc['usb_connected'] and last_fc['device_path']=='/dev/ttyACM31' and not last_fc['network_configured']
        assert set(counts)=={'ACM31'} and counts['ACM31']['HIL_SENSOR']>=570 and counts['ACM31']['HIL_GPS']>=21
    else:
        assert last_fc['network_connected'] and last_fc['network_local_port']==17460
        assert 'ACM31' not in counts and counts['sensor']['HIL_SENSOR']>=570 and counts['gps']['HIL_GPS']>=21
        assert not counts['sensor']['HIL_GPS'] and not counts['gps']['HIL_SENSOR']
rx.sendto(b'VCMD\x02',sim)
wait(lambda p:p.get('kind')=='control_ack' and p.get('state')=='stopped')
assert last_fc['actuator_rate_hz']>20,last_fc
print('PASS',mode,flush=True)
