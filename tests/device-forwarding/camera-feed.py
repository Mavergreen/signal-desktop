# platform: host-agnostic -- Python fixture for the isolated camera smoke test
import concurrent.futures
from pathlib import Path
import socket
import struct
import time

from porthole_camera_endpoint import FRAME_BYTES, FPS
from porthole_camera_session import CameraSession
from porthole_device_session import DeviceWire


endpoint = 'a' * 64
host, linux = socket.socketpair()
with host, linux, concurrent.futures.ThreadPoolExecutor() as workers:
    broker = workers.submit(CameraSession(linux, None).run)
    host.settimeout(5)
    wire = DeviceWire(host)
    try:
        pending = Path('/tmp/porthole-camera-probe/enumerated-without-camera')
        deadline = time.monotonic() + 8
        while not pending.exists() and time.monotonic() < deadline:
            time.sleep(.05)
        if not pending.exists():
            raise RuntimeError('Electron did not enumerate before camera forwarding was enabled')
        camera = {'kind': 'camera', 'endpoint_id': endpoint, 'label': 'Porthole Synthetic Camera'}
        wire.send_control({'type': 'catalog', 'version': 1, 'devices': [camera]})
        assert wire.receive() == {'type': 'catalog-ready', 'version': 1}
        open_request = wire.receive()
        assert open_request['type'] == 'open' and open_request['endpoint_id'] == endpoint
        print('CAMERA active consumer opened exact endpoint', flush=True)
        stream = open_request['stream']
        wire.send_control({'type': 'opened', 'stream': stream})
        frame = bytes((0x28, 0x50, 0xa0, 0xff)) * (FRAME_BYTES // 4)
        packet = struct.pack('!BII', 3, len(frame) + 4, stream) + frame
        first_frame = pending.with_name('received-frame')
        deadline = time.monotonic() + 5
        while not first_frame.exists() and time.monotonic() < deadline:
            host.sendall(packet)
            time.sleep(1 / FPS)
        if not first_frame.exists():
            raise RuntimeError('Electron did not acknowledge the first camera frame')
        wire.send_control({'type': 'catalog', 'version': 1, 'devices': []})
        assert wire.receive() == {'type': 'close', 'stream': stream}
        assert wire.receive() == {'type': 'catalog-ready', 'version': 1}
        cleared_frame = pending.with_name('cleared-frame')
        deadline = time.monotonic() + 6
        while not cleared_frame.exists() and time.monotonic() < deadline:
            time.sleep(.05)
        if not cleared_frame.exists():
            raise RuntimeError('Electron kept displaying the disconnected camera')
        wire.send_control({'type': 'catalog', 'version': 1, 'devices': [camera]})
        assert wire.receive() == {'type': 'catalog-ready', 'version': 1}
        open_request = wire.receive()
        assert open_request['type'] == 'open' and open_request['endpoint_id'] == endpoint
        stream = open_request['stream']
        wire.send_control({'type': 'opened', 'stream': stream})
        packet = struct.pack('!BII', 3, len(frame) + 4, stream) + frame
        recovered = pending.with_name('recovered')
        deadline = time.monotonic() + 5
        while not recovered.exists() and time.monotonic() < deadline:
            host.sendall(packet)
            time.sleep(1 / FPS)
        if not recovered.exists():
            raise RuntimeError('Electron did not resume the reconnected camera')
    finally:
        host.shutdown(socket.SHUT_RDWR)
        broker.result(timeout=3)
