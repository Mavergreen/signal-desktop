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
    const signals = new Map([
        ['Camera probe received first frame', 'received-frame'],
        ['Camera probe cleared stale frame', 'cleared-frame'],
        ['Camera probe recovered', 'recovered'],
    ]);
    w.webContents.on('console-message', event => {
        const signal = signals.get(event.message);
        if (signal) fs.writeFileSync('/tmp/porthole-camera-probe/' + signal, '');
    });
    const adapter = fs.readFileSync('/tmp/porthole-camera-probe/porthole-signal-camera.cjs', 'utf8');
    const result = await w.webContents.executeJavaScript(`(async () => {
        const module = {exports: {}};
        ${adapter}
        return (${async (createCameraRecovery) => {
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
            let sentRecoveredFrame = false;
            const owner = {
                mediaStream: stream, localPreview: video, sender: {},
                updateLocalPreviewSourceObject() { video.srcObject = this.mediaStream ?? null; },
                async spawnSender(input) {
                    this.spawnedSenderRunning = true;
                    const [source] = input.getVideoTracks();
                    const reader = new MediaStreamTrackProcessor({track: source}).readable.getReader();
                    try {
                        while (input === this.mediaStream) {
                            const frame = await reader.read();
                            if (frame.done) break;
                            frame.value.close();
                            if (input !== stream) sentRecoveredFrame = true;
                        }
                    } finally {
                        await reader.cancel();
                        reader.releaseLock();
                        this.spawnedSenderRunning = false;
                    }
                },
            };
            const recovery = createCameraRecovery({media: navigator.mediaDevices,
                TrackProcessor: globalThis.MediaStreamTrackProcessor, stallMs: 1400, retryMs: 300});
            recovery.watch(owner, stream, {});
            void owner.spawnSender(stream);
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
            console.log('Camera probe received first frame');
            async function waitFor(predicate) {
                for (let attempt = 0; attempt < 65; attempt++) {
                    if (predicate()) return;
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
                throw new Error('Camera state did not change');
            }
            await waitFor(() => !video.srcObject && document.querySelector('[role=status]')?.textContent === 'Camera unavailable');
            console.log('Camera probe cleared stale frame');
            await waitFor(() => video.srcObject && video.srcObject !== stream);
            await video.play();
            await new Promise(resolve => video.requestVideoFrameCallback(resolve));
            await waitFor(() => sentRecoveredFrame);
            result.recovered = !document.querySelector('[role=status]') &&
                video.srcObject.getVideoTracks()[0].label === track.label;
            console.log('Camera probe recovered');
            recovery.stop(owner);
            video.srcObject.getTracks().forEach(candidate => candidate.stop());
            return result;
        } catch (error) {
            return { name: error.name, message: error.message };
        }
    }})(module.exports.createCameraRecovery);
    })()`);
    console.log('CAMERA Result', JSON.stringify(result));
    app.exit(result.width && result.deviceNames.includes('Porthole Synthetic Camera') &&
        result.recovered ? 0 : 1);
}).catch(error => { console.error('CAMERA Error', error); app.exit(1); });
setTimeout(() => app.exit(2), 22000);
