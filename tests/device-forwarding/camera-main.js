const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
app.setPath('userData', '/tmp/porthole-camera-probe-profile');
app.commandLine.appendSwitch('enable-features', 'WebRtcPipeWireCamera');
app.whenReady().then(async () => {
    const w = new BrowserWindow({ webPreferences: { backgroundThrottling: false } });
    w.webContents.session.setPermissionRequestHandler((wc, permission, done) => done(permission === 'media'));
    w.webContents.session.setPermissionCheckHandler((wc, permission) => permission === 'media');
    await w.loadURL('file:///tmp/porthole-camera-probe/index.html');
    const initialCount = await w.webContents.executeJavaScript(
        'navigator.mediaDevices.enumerateDevices().then(devices => devices.filter(d => d.kind === "videoinput").length)'
    );
    if (initialCount !== 0) throw new Error('Expected no camera before Porthole enables it');
    fs.writeFileSync('/tmp/porthole-camera-probe/enumerated-without-camera', '');
    const result = await w.webContents.executeJavaScript('(' + (async () => {
        try {
            let hasCamera = false;
            for (let attempt = 0; attempt < 50; attempt++) {
                const devices = await navigator.mediaDevices.enumerateDevices();
                if (devices.some(d => d.kind === 'videoinput')) {
                    hasCamera = true;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!hasCamera) throw new Error('Camera did not appear after enabling forwarding');
            const stream = await navigator.mediaDevices.getUserMedia({ video: true });
            const [track] = stream.getVideoTracks();
            const video = document.querySelector('video');
            video.srcObject = stream;
            await video.play();
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const context = canvas.getContext('2d', { willReadFrequently: true });
            const pixel = await new Promise(resolve => {
                function readFrame() {
                    context.drawImage(video, 0, 0, 1, 1);
                    const rgba = [...context.getImageData(0, 0, 1, 1).data];
                    if (rgba[0] > 120 && rgba[1] > 50 && rgba[2] < 65) resolve(rgba);
                    else video.requestVideoFrameCallback(readFrame);
                }
                video.requestVideoFrameCallback(readFrame);
            });
            const devices = await navigator.mediaDevices.enumerateDevices();
            const result = {
                label: track.label, deviceNames: devices.filter(d => d.kind === 'videoinput').map(d => d.label),
                width: video.videoWidth, height: video.videoHeight, pixel
            };
            track.stop();
            return result;
        } catch (error) {
            return { name: error.name, message: error.message };
        }
    }).toString() + ')()');
    console.log('CAMERA Result', JSON.stringify(result));
    app.exit(result.width && result.deviceNames.includes('Porthole Synthetic Camera') ? 0 : 1);
}).catch(error => { console.error('CAMERA Error', error); app.exit(1); });
setTimeout(() => app.exit(2), 22000);
