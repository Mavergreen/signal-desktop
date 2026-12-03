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
        wire.send_control({'type': 'catalog', 'version': 1, 'devices': [
            {'kind': 'camera', 'endpoint_id': endpoint, 'label': 'Porthole Synthetic Camera'},
        ]})
        assert wire.receive() == {'type': 'catalog-ready', 'version': 1}
        open_request = wire.receive()
        assert open_request['type'] == 'open' and open_request['endpoint_id'] == endpoint
        print('CAMERA active consumer opened exact endpoint', flush=True)
        stream = open_request['stream']
        wire.send_control({'type': 'opened', 'stream': stream})
        frame = bytes((0x28, 0x50, 0xa0, 0xff)) * (FRAME_BYTES // 4)
        packet = struct.pack('!BII', 3, len(frame) + 4, stream) + frame
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            host.sendall(packet)
            time.sleep(1 / FPS)
    finally:
        host.shutdown(socket.SHUT_RDWR)
        broker.result(timeout=3)
