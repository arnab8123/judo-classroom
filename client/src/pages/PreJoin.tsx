import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, CameraOff, ChevronDown, Mic, MicOff, Moon, RefreshCw, ShieldCheck, Sun, Video } from 'lucide-react';
import type { Classroom } from '../api';

type MediaChoice = { cameraEnabled: boolean; micEnabled: boolean; cameraId: string; micId: string };
type DeviceStatus = 'off' | 'checking' | 'ready' | 'muted' | 'blocked' | 'missing' | 'unavailable';
const statusLabels: Record<DeviceStatus, string> = {
  off: 'off', checking: 'checking…', ready: 'ready', muted: 'muted by device',
  blocked: 'permission denied', missing: 'not found', unavailable: 'unavailable',
};

function errorStatus(error: unknown): DeviceStatus {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing';
  return 'unavailable';
}

function useDevicePreview(
  kind: 'audio' | 'video', enabled: boolean, deviceId: string, onUnavailableSelection: () => void,
) {
  const [preview, setPreview] = useState<{ status: DeviceStatus; track?: MediaStreamTrack }>({ status: 'off' });
  useEffect(() => {
    let active = true;
    let track: MediaStreamTrack | undefined;
    const update = () => {
      if (!active || !track) return;
      if (track.readyState !== 'live') setPreview({ status: 'missing' });
      else setPreview({ status: track.muted ? 'muted' : 'ready', track });
    };

    if (!enabled) {
      setPreview({ status: 'off' });
      return;
    }
    setPreview({ status: 'checking' });
    const capture = (id: string) => navigator.mediaDevices.getUserMedia({
      [kind]: id ? { deviceId: { exact: id } } : kind === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 } } : true,
    });
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Media capture unavailable');
        let stream: MediaStream;
        try { stream = await capture(deviceId); }
        catch (error) {
          if (!active) return;
          if (!deviceId || errorStatus(error) !== 'missing') throw error;
          onUnavailableSelection();
          return;
        }
        if (!active) {
          stream.getTracks().forEach((item) => item.stop());
          return;
        }
        track = stream.getTracks()[0];
        if (!track) { setPreview({ status: 'missing' }); return; }
        for (const event of ['mute', 'unmute', 'ended']) track.addEventListener(event, update);
        update();
      } catch (error) {
        if (active) setPreview({ status: errorStatus(error) });
      }
    }
    void start();
    return () => {
      active = false;
      if (!track) return;
      for (const event of ['mute', 'unmute', 'ended']) track.removeEventListener(event, update);
      track.stop();
    };
  }, [kind, enabled, deviceId, onUnavailableSelection]);
  return preview;
}

function MicrophoneMeter({ track }: { track: MediaStreamTrack }) {
  const meter = useRef<HTMLMeterElement>(null);
  const audioContext = useRef<AudioContext | null>(null);
  const [canStart, setCanStart] = useState(false);

  useEffect(() => {
    if (!window.AudioContext) return;
    const audio = new AudioContext();
    audioContext.current = audio;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    const samples = new Float32Array(analyser.fftSize);
    const source = audio.createMediaStreamSource(new MediaStream([track]));
    source.connect(analyser);
    const updateState = () => setCanStart(audio.state === 'suspended');
    audio.addEventListener('statechange', updateState);
    updateState();
    let frame: number;
    const measure = () => {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
      if (meter.current) meter.current.value = Math.min(1, rms * 5);
      frame = requestAnimationFrame(measure);
    };
    frame = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(frame);
      audio.removeEventListener('statechange', updateState);
      audioContext.current = null;
      source.disconnect();
      void audio.close().catch(() => {});
    };
  }, [track]);

  return (
    <div className="mic-test">
      <label htmlFor="mic-level">Microphone level</label>
      <meter ref={meter} id="mic-level" min={0} max={1} defaultValue={0} />
      {canStart && <button type="button" className="button button-outline button-small" onClick={() => void audioContext.current?.resume().catch(() => {})}>Start mic test</button>}
    </div>
  );
}

export default function PreJoin({ pending, busy, error, onBack, onJoin, theme, onToggleTheme }: {
  pending: { code: string; displayName: string; room: Classroom };
  busy: boolean; error: string; onBack: () => void; onJoin: (choice: MediaChoice) => Promise<void>;
  theme: 'light' | 'dark'; onToggleTheme: () => void;
}) {
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraId, setCameraId] = useState('');
  const [micId, setMicId] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [deviceNotice, setDeviceNotice] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const resetCamera = useCallback(() => { setCameraId(''); setDeviceNotice('Selected camera unavailable. Trying the default camera.'); }, []);
  const resetMic = useCallback(() => { setMicId(''); setDeviceNotice('Selected microphone unavailable. Trying the default microphone.'); }, []);
  const camera = useDevicePreview('video', cameraEnabled, cameraId, resetCamera);
  const microphone = useDevicePreview('audio', micEnabled, micId, resetMic);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = camera.track ? new MediaStream([camera.track]) : null;
  }, [camera.track]);

  useEffect(() => {
    let active = true;
    const media = navigator.mediaDevices;
    const updateDevices = async () => {
      try {
        const devices = await media.enumerateDevices();
        if (!active) return;
        setCameras(devices.filter((device) => device.kind === 'videoinput'));
        setMicrophones(devices.filter((device) => device.kind === 'audioinput'));
      } catch { /* The preview status already describes unavailable devices. */ }
    };
    if (!media?.enumerateDevices) return;
    void updateDevices();
    media.addEventListener?.('devicechange', updateDevices);
    return () => { active = false; media.removeEventListener?.('devicechange', updateDevices); };
  }, [camera.track, microphone.track]);

  const join = (muted: boolean) => onJoin({
    cameraEnabled: cameraEnabled && camera.status === 'ready',
    micEnabled: !muted && micEnabled && microphone.status === 'ready',
    cameraId,
    micId,
  });

  return <div className="prejoin-page">
    <header className="topbar prejoin-topbar"><button className="icon-button" aria-label="Go back" onClick={onBack}><ArrowLeft size={19} /></button><a className="brand" href="#" onClick={(e) => { e.preventDefault(); onBack(); }}><span className="brand-mark brand-mark-logo"><img src="/judo-logo.svg" alt="" /></span><span>Judo</span></a><span className="secure-label"><ShieldCheck size={14} /> Secure classroom</span>{!navigator.userAgent.includes('JudoAndroidApp') && <button className="theme-toggle" onClick={onToggleTheme} aria-label="Toggle color theme">{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}<span>{theme === 'dark' ? 'Light' : 'Dark'}</span></button>}</header>
    <main className="prejoin-main">
      <div className="prejoin-copy"><h1>Before you join</h1><p>Check your camera and microphone for this lesson.</p>
        <div className="prejoin-room"><span className="room-avatar"><Video size={21} /></span><div><strong>{pending.room.title}</strong><span>{pending.room.language} lesson · Code {pending.code}</span></div><span className="status-pill status-live"><span className="online-dot" /> Ready</span></div>
        <div className="privacy-note"><ShieldCheck size={18} /><div><strong>Joining as {pending.displayName}</strong><span>You can join with your camera and microphone off.</span></div></div>
      </div>
      <div className="prejoin-media-column">
        <div className="preview-stage">
          {cameraEnabled && camera.track ? <video ref={videoRef} autoPlay playsInline muted className="preview-video" /> : <div className="preview-placeholder"><div className="preview-avatar">{pending.displayName?.[0]?.toUpperCase() || 'Y'}</div><strong>{`Camera ${statusLabels[camera.status]}`}</strong>{cameraEnabled && camera.status !== 'checking' && <span>Check camera access or choose another device.</span>}</div>}
          <div className="preview-name-tag"><span className="online-dot" /> {pending.displayName}</div>
          {deviceNotice && <div className="preview-warning" role="status">{deviceNotice}</div>}
          <div className="preview-controls">
            <button className={`round-control ${micEnabled ? '' : 'control-off'}`} onClick={() => setMicEnabled((v) => !v)} aria-label={micEnabled ? 'Turn microphone off' : 'Turn microphone on'} title={micEnabled ? 'Turn microphone off' : 'Turn microphone on'}>{micEnabled ? <Mic size={19} /> : <MicOff size={19} />}</button>
            <button className={`round-control ${cameraEnabled ? '' : 'control-off'}`} onClick={() => setCameraEnabled((v) => !v)} aria-label={cameraEnabled ? 'Turn camera off' : 'Turn camera on'} title={cameraEnabled ? 'Turn camera off' : 'Turn camera on'}>{cameraEnabled ? <Camera size={19} /> : <CameraOff size={19} />}</button>
            <button className={`round-control ${devicesOpen ? 'control-selected' : ''}`} onClick={() => setDevicesOpen((v) => !v)} aria-label="Device settings" aria-expanded={devicesOpen} title="Device settings"><ChevronDown size={18} /></button>
          </div>
        </div>
        {devicesOpen && <div className="device-picker">
          <label>Camera<select value={cameraId} onChange={(e) => setCameraId(e.target.value)} disabled={!cameraEnabled}><option value="">Default camera</option>{cameras.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${d.deviceId.slice(0, 5)}`}</option>)}</select></label>
          <label>Microphone<select value={micId} onChange={(e) => setMicId(e.target.value)} disabled={!micEnabled}><option value="">Default microphone</option>{microphones.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${d.deviceId.slice(0, 5)}`}</option>)}</select></label>
          <button className="button button-quiet" onClick={() => { setCameraId(''); setMicId(''); }}><RefreshCw size={14} /> Reset devices</button>
        </div>}
        <div className="prejoin-bottom">
          <div className="prejoin-audio-status" role="status">
            <span>Microphone {statusLabels[microphone.status]}</span>
            <span className="small-separator">·</span>
            <span>Camera {statusLabels[camera.status]}</span>
          </div>
          {microphone.status === 'ready' && microphone.track && <MicrophoneMeter track={microphone.track} />}
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="prejoin-join-actions">
            <button className="button button-primary" onClick={() => void join(false)} disabled={busy}>{busy ? 'Joining…' : <>Join classroom <Video size={17} /></>}</button>
            <button className="button button-outline" onClick={() => void join(true)} disabled={busy}><MicOff size={17} /> Join muted</button>
          </div>

        </div>
      </div>
    </main>
  </div>;
}
