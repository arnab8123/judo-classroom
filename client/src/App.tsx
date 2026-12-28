import type React from 'react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, BookOpen, CalendarClock, CalendarDays, Check,
  ChevronRight, Copy, Download, GraduationCap, Link2, Moon,
  Settings2, ShieldCheck, Smartphone, Sun, UserRound, Video, X, Zap
} from 'lucide-react';
import { API_BASE, Classroom, RoomSession, createRoom, finishOAuth, getTeacherToken, getTeacherUser, joinRoom, lookupRoom, logoutTeacher, saveTeacherSession } from './api';
import PreJoin from './pages/PreJoin';
import Dialog from './components/Dialog';
import TeacherDashboard from './pages/TeacherDashboard';
import './styles.css';
import './workspace.css';

const ClassroomView = lazy(() => import('./pages/Classroom'));

function roomCodeInUrl() {
  return new URLSearchParams(window.location.search).get('room')?.trim().toUpperCase() || '';
}

type Page = 'home' | 'prejoin' | 'classroom' | 'teacher';
type PendingJoin = { code: string; displayName: string; room: Classroom };
type MediaChoice = { cameraEnabled: boolean; micEnabled: boolean; cameraId: string; micId: string };
type Theme = 'light' | 'dark';
type MeetingIntent = { kind: 'instant' | 'schedule' | 'host'; title: string; language: string; permanent: boolean; scheduledAt?: string };
type RecentClass = { code: string; title: string; language: string; displayName: string; leftAt: number };
const RECENT_CLASS_KEY = 'judoRecentClass';

export default function App() {
  const [page, setPage] = useState<Page>('home');
  const [inviteCode, setInviteCode] = useState(roomCodeInUrl);
  const [pending, setPending] = useState<PendingJoin | null>(null);
  const [session, setSession] = useState<RoomSession | null>(null);
  const reconnectRequest = useRef<AbortController | null>(null);
  const [mediaChoice, setMediaChoice] = useState<MediaChoice>({ cameraEnabled: true, micEnabled: true, cameraId: '', micId: '' });
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  const [theme, setTheme] = useState<Theme>(() => {
    const isAndroidApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('JudoAndroidApp');
    if (isAndroidApp) return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const saved = localStorage.getItem('judoTheme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const isAndroidApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('JudoAndroidApp');
  const [hasThemeChoice, setHasThemeChoice] = useState(() => !isAndroidApp && ['dark', 'light'].includes(localStorage.getItem('judoTheme') || ''));
  const [hostIntent, setHostIntent] = useState<MeetingIntent | null>(null);
  const [inviteRoom, setInviteRoom] = useState<Classroom | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (!isAndroidApp && hasThemeChoice) localStorage.setItem('judoTheme', theme);
  }, [theme, hasThemeChoice]);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const syncSystemTheme = () => { if (isAndroidApp || !hasThemeChoice) setTheme(media.matches ? 'dark' : 'light'); };
    media.addEventListener?.('change', syncSystemTheme);
    return () => media.removeEventListener?.('change', syncSystemTheme);
  }, [hasThemeChoice, isAndroidApp]);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = fragment.get('host_auth_token');
    const authError = fragment.get('host_auth_error');
    if (token) {
      window.history.replaceState({}, '', window.location.pathname + window.location.search);
      const remember = sessionStorage.getItem('judoRememberTeacher') !== 'false';
      sessionStorage.removeItem('judoRememberTeacher');
      finishOAuth(token).then(({ user }) => {
        saveTeacherSession(token, user, remember);
        setPage('teacher');
      }).catch(() => { setError('Could not finish sign-in. Please try again.'); setPage('teacher'); });
    } else if (authError) {
      window.history.replaceState({}, '', window.location.pathname + window.location.search);
      setError(authError === 'provider_unavailable' ? 'That sign-in option needs to be configured by the site owner.' : authError === 'account_exists' ? 'An account already uses this email. Sign in with it first.' : 'Sign-in did not finish. Please try again.');
      setPage('teacher');
    }
  }, []);

  useEffect(() => {
    const goBack = () => {
      reconnectRequest.current?.abort();
      setInviteCode(roomCodeInUrl());
      setPending(null);
      setSession(null);
      setError('');
      setPage(window.history.state?.judoPage === 'teacher' && getTeacherToken() ? 'teacher' : 'home');
      sessionStorage.removeItem('classroomSessionToken');
    };
    window.addEventListener('popstate', goBack);
    return () => window.removeEventListener('popstate', goBack);
  }, []);

  useEffect(() => {
    const handleAndroidBack = (event: Event) => {
      if (page === 'prejoin') {
        event.preventDefault();
        window.history.back();
      } else if (page === 'teacher') {
        event.preventDefault();
        setPage('home');
        setHostIntent(null);
        setError('');
      } else if (page === 'home' && inviteCode) {
        event.preventDefault();
        const url = new URL(window.location.href);
        url.searchParams.delete('room');
        window.history.replaceState({}, '', url);
        setInviteCode('');
      }
    };
    window.addEventListener('judo-back', handleAndroidBack);
    return () => window.removeEventListener('judo-back', handleAndroidBack);
  }, [page, inviteCode]);

  useEffect(() => { window.scrollTo(0, 0); }, [page, inviteCode]);

  const previewRoom = (room: Classroom, displayName: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('room', room.code);
    if (page === 'teacher') window.history.replaceState({ judoPage: 'teacher' }, '');
    window.history.pushState({ judoPreview: true }, '', url);
    setInviteCode(room.code);
    setPending({ code: room.code, displayName, room });
    setPage('prejoin');
  };

  const beginJoin = async (code: string, displayName: string) => {
    setError('');
    try {
      const { room } = await lookupRoom(code);
      previewRoom(room, displayName);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not find that meeting.'); }
  };

  const enterClassroom = async (choice: MediaChoice) => {
    if (!pending || joining) return;
    setJoining(true);
    setError('');
    try {
      const result = await joinRoom(pending.code, pending.displayName);
      setSession(result);
      setMediaChoice(choice);
      setInviteRoom(null);
      setPage('classroom');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join this classroom.');
    } finally { setJoining(false); }
  };

  const createMeeting = async (intent: MeetingIntent) => {
    setError('');
    if (!getTeacherToken()) {
      setHostIntent(intent);
      setPage('teacher');
      return;
    }
    try {
      const { room } = await createRoom(intent.title, intent.language, intent.permanent, intent.scheduledAt);
      setInviteRoom(room);
      setPending(null);
      setPage('home');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not create the meeting.';
      // Expired teacher tokens used to strand users on the dashboard and make every
      // create action fail. Clear stale credentials and preserve the requested action.
      if (/sign.?in has expired|teacher sign.?in required|sign in again|teacher access required/i.test(message)) {
        logoutTeacher();
        setHostIntent(intent);
        setError('Your sign-in expired. Sign in again to create this meeting.');
        setPage('teacher');
        return;
      }
      setError(message);
      setPage('home');
    }
  };

  const onTeacherAuthenticated = () => {
    if (hostIntent) {
      const intent = hostIntent;
      setHostIntent(null);
      void createMeeting(intent);
    }
  };

  const enterFromTeacherDashboard = async (room: Classroom) => {
    setError('');
    previewRoom(room, getStoredTeacherName());
  };

  const reconnectClassroom = async () => {
    if (!session) return;
    reconnectRequest.current?.abort();
    const request = new AbortController();
    reconnectRequest.current = request;
    try {
      const resumed = await joinRoom(session.room.code, session.displayName, request.signal);
      if (request.signal.aborted) return;
      setMediaChoice((previous) => ({ ...previous, cameraEnabled: false, micEnabled: false }));
      setSession(resumed);
    } finally {
      if (reconnectRequest.current === request) reconnectRequest.current = null;
    }
  };

  const leaveClassroom = () => {
    reconnectRequest.current?.abort();
    if (session) {
      const recent: RecentClass = { code: session.room.code, title: session.room.title, language: session.room.language, displayName: session.displayName, leftAt: Date.now() };
      localStorage.setItem(RECENT_CLASS_KEY, JSON.stringify(recent));
    }
    sessionStorage.removeItem('classroomSessionToken');
    setSession(null);
    setPending(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url);
    setInviteCode('');
    setPage(getTeacherToken() ? 'teacher' : 'home');
  };

  if (page === 'prejoin' && pending) return <PreJoin theme={theme} onToggleTheme={() => { setHasThemeChoice(true); setTheme((value) => value === 'light' ? 'dark' : 'light'); }} pending={pending} busy={joining} error={error} onBack={() => window.history.back()} onJoin={enterClassroom} />;
  if (page === 'classroom' && session) return <Suspense fallback={<p className="invite-status" role="status">Opening classroom…</p>}><ClassroomView theme={theme} onToggleTheme={() => { setHasThemeChoice(true); setTheme((value) => value === 'light' ? 'dark' : 'light'); }} session={session} mediaChoice={mediaChoice} onLeave={leaveClassroom} onReconnect={reconnectClassroom} /></Suspense>;
  if (page === 'teacher') return <TeacherDashboard theme={theme} onToggleTheme={() => { setHasThemeChoice(true); setTheme((value) => value === 'light' ? 'dark' : 'light'); }} onBack={() => { setPage('home'); setHostIntent(null); }} onEnterRoom={enterFromTeacherDashboard} onAuthenticated={onTeacherAuthenticated} hostIntent={Boolean(hostIntent)} initialError={error} />;

  if (inviteCode && !inviteRoom) return <InviteScreen key={inviteCode} code={inviteCode} onContinue={previewRoom} />;

  return <LandingPage
    onJoin={beginJoin}
    error={error}
    onTeacher={() => { setPage('teacher'); setError(''); }}
    theme={theme}
    onToggleTheme={() => { setHasThemeChoice(true); setTheme((value) => value === 'light' ? 'dark' : 'light'); }}
    onCreateMeeting={createMeeting}
    inviteRoom={inviteRoom}
    onCloseInvite={() => setInviteRoom(null)}
    onJoinCreated={(code) => { setInviteRoom(null); void beginJoin(code, getStoredTeacherName()); }}
  />;
}

function AndroidSettingsButton() {
  const bridge = (window as Window & { JudoNative?: { openSettings?: () => void } }).JudoNative;
  if (!bridge?.openSettings) return null;
  return <button className="icon-button" aria-label="App settings" onClick={() => bridge.openSettings?.()}><Settings2 size={18} /></button>;
}

function InviteScreen({ code, onContinue }: {
  code: string;
  onContinue: (room: Classroom, displayName: string) => void;
}) {
  const [room, setRoom] = useState<Classroom | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState(() => getTeacherUser()?.name || '');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError('');
    lookupRoom(code).then(({ room: result }) => {
      if (!cancelled) setRoom(result);
    }).catch((err: Error) => {
      if (!cancelled) setError(err.message || 'Could not load the classroom.');
    });
    return () => { cancelled = true; };
  }, [code, attempt]);

  return (
    <div className="meet-landing-shell invite-page">
      <header className="topbar meet-topbar">
        <a className="brand meet-brand" href="/" aria-label="Judo home"><span className="brand-mark brand-mark-logo"><img src="/judo-logo.svg" alt="" /></span>Judo</a>
        <AndroidSettingsButton />
      </header>
      <main className="invite-card meet-join-card">
        <div className="invite-symbol"><Link2 size={23} /></div><p className="invite-code">Invitation · {code}</p>
        <h1>{room?.title || 'Classroom invitation'}</h1>
        {room ? (
          <form className="meet-join-form" onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) onContinue(room, name.trim());
          }}>
            <label htmlFor="invite-name">Your name</label>
            <input id="invite-name" autoComplete="name" maxLength={50} required value={name} onChange={(event) => setName(event.target.value)} />
            <button className="button button-primary button-wide" disabled={!name.trim()}>Continue <ArrowRight size={17} /></button>
          </form>
        ) : error ? (
          <>
            <p className="form-error" role="alert">{error}</p>
            <button className="button button-outline" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
          </>
        ) : <p role="status">Loading classroom…</p>}
      </main>
    </div>
  );
}

function getStoredTeacherName() {
  return getTeacherUser()?.name || 'Teacher';
}

function defaultDateTimeLocal() {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function LandingPage({ onJoin, error, onTeacher, theme, onToggleTheme, onCreateMeeting, inviteRoom, onCloseInvite, onJoinCreated }: {
  onJoin: (code: string, name: string) => Promise<void>;
  error: string;
  onTeacher: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  onCreateMeeting: (intent: MeetingIntent) => Promise<void>;
  inviteRoom: Classroom | null;
  onCloseInvite: () => void;
  onJoinCreated: (code: string) => void;
}) {
  const isAndroidApp = typeof navigator !== 'undefined' && navigator.userAgent.includes('JudoAndroidApp');
  const [name, setName] = useState(() => getTeacherUser()?.name || '');
  const [code, setCode] = useState('');
  const [homeSection, setHomeSection] = useState(() => window.location.hash === '#host' ? 'host' : 'join');
  useEffect(() => {
    const readSection = () => setHomeSection(window.location.hash === '#host' ? 'host' : 'join');
    const backFromHost = (event: Event) => {
      if (window.location.hash !== '#host' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (window.history.state?.judoHost) window.history.back();
      else {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        readSection();
      }
    };
    window.addEventListener('hashchange', readSection);
    window.addEventListener('judo-back', backFromHost);
    return () => {
      window.removeEventListener('hashchange', readSection);
      window.removeEventListener('judo-back', backFromHost);
    };
  }, []);

  const selectSection = (section: 'join' | 'host') => {
    if (section === homeSection) return;
    const url = new URL(window.location.href);
    url.hash = section === 'host' ? 'host' : '';
    if (section === 'host') window.history.pushState({ judoHost: true }, '', url);
    else if (window.history.state?.judoHost) window.history.back();
    else window.history.replaceState(null, '', url);
    setHomeSection(section);
    window.scrollTo(0, 0);
  };
  const [busy, setBusy] = useState(false);
  const [modalType, setModalType] = useState<'schedule' | 'host' | null>(null);
  const [meetingTitle, setMeetingTitle] = useState('New meeting');
  const [language, setLanguage] = useState('German');
  const [scheduledAt, setScheduledAt] = useState(defaultDateTimeLocal);
  const [createBusy, setCreateBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [recentClass, setRecentClass] = useState<RecentClass | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(RECENT_CLASS_KEY) || 'null') as RecentClass | null;
      return value && typeof value.code === 'string' && typeof value.displayName === 'string' ? value : null;
    } catch { return null; }
  });

  useEffect(() => { setCopied(false); setCopiedCode(false); }, [inviteRoom?.code]);
  useEffect(() => {
    if (!recentClass) return;
    let active = true;
    const verifyRecentClass = () => {
      lookupRoom(recentClass.code).then(({ room }) => {
        if (active) setRecentClass((current) => current?.code === room.code ? { ...current, title: room.title, language: room.language } : current);
      }).catch((error) => {
        if (!active || !/does not exist or has ended|classroom not found/i.test(error instanceof Error ? error.message : '')) return;
        localStorage.removeItem(RECENT_CLASS_KEY);
        setRecentClass(null);
      });
    };
    verifyRecentClass();
    const timer = window.setInterval(verifyRecentClass, 30000);
    window.addEventListener('focus', verifyRecentClass);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', verifyRecentClass); };
  }, [recentClass?.code]);

  const submitJoin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !code.trim()) return;
    setBusy(true);
    await onJoin(code.trim(), name.trim());
    setBusy(false);
  };

  const createInstant = async () => {
    setCreateBusy(true);
    await onCreateMeeting({ kind: 'instant', title: 'Instant meeting', language: 'General', permanent: false });
    setCreateBusy(false);
  };

  const submitModal = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!meetingTitle.trim()) return;
    if (modalType === 'schedule' && (!scheduledAt || new Date(scheduledAt).getTime() <= Date.now())) return;
    setCreateBusy(true);
    const intent: MeetingIntent = modalType === 'schedule'
      ? { kind: 'schedule', title: meetingTitle.trim(), language, permanent: true, scheduledAt }
      : { kind: 'host', title: meetingTitle.trim(), language, permanent: true };
    await onCreateMeeting(intent);
    setCreateBusy(false);
    setModalType(null);
  };

  const teacherUser = getTeacherUser();
  const inviteLink = inviteRoom ? `${window.location.origin}/?room=${encodeURIComponent(inviteRoom.code)}` : '';

  const copyText = async (text: string, setDone: (value: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
    } catch {
      window.prompt('Copy this meeting information:', text);
    }
  };

  const hostTools = [
    { icon: Zap, title: 'Start a meeting now', detail: 'Open a room for this session.', activate: createInstant },
    { icon: CalendarDays, title: 'Schedule for later', detail: 'Set a date and share the invite.', activate: () => { setMeetingTitle('Team meeting'); setScheduledAt(defaultDateTimeLocal()); setModalType('schedule'); } },
    { icon: BookOpen, title: 'Create a reusable room', detail: 'Use the same link for recurring classes.', activate: () => { setMeetingTitle('My meeting room'); setModalType('host'); } },
  ];

  return <div className="workspace-home meet-landing-shell" data-section={homeSection}>
    <header className="workspace-header">
      <div className="workspace-bar">
        <a className="workspace-brand" href="/" aria-label="Judo home"><img src="/judo-logo.svg" alt="" />Judo</a>
        <span className="workspace-location">Classroom</span>
        <div className="workspace-utilities">
          <AndroidSettingsButton />
          {!isAndroidApp && <button className="workspace-theme" onClick={onToggleTheme} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}>{theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}</button>}
          <button className="workspace-account" onClick={onTeacher}><UserRound size={16} />{teacherUser ? 'Host dashboard' : 'Host sign in'}</button>
        </div>
      </div>
    </header>

    <main className="workspace-main">
      <div className="workspace-columns">
        <section className="workspace-panel workspace-join" aria-label="Join a class">
          <h2><Video size={22} />Join a class</h2>
          {recentClass && <div className="workspace-recent"><Video size={18} /><div><small>Recent classroom</small><strong>{recentClass.title}</strong></div><button className="button button-outline" disabled={busy} onClick={async () => { setBusy(true); await onJoin(recentClass.code, recentClass.displayName); setBusy(false); }}>Rejoin</button></div>}
          <form className="workspace-form" onSubmit={submitJoin}>
            <div><label htmlFor="meet-display-name">Your name</label><div className="workspace-field"><UserRound size={17} /><input id="meet-display-name" autoComplete="name" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter your name" required /></div></div>
            <div><label htmlFor="meet-room-code">Meeting code or invite link</label><div className="workspace-field"><Link2 size={17} /><input id="meet-room-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" value={code} onChange={(e) => { const value = e.target.value; const match = value.match(/[?&]room=([^&#]+)/); try { setCode(match ? decodeURIComponent(match[1]).trim().toUpperCase() : value); } catch { setCode(value); } }} placeholder="Paste a link or type a code" required /></div></div>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="workspace-submit" disabled={busy}>{busy ? 'Checking room…' : 'Join meeting'} <ArrowRight size={18} /></button>
          </form>
          <p className="workspace-note"><ShieldCheck size={15} /> Students can join without an account.</p>
        </section>

        <section className="workspace-panel workspace-host" aria-label="Host a meeting">
          <h2><GraduationCap size={23} />Host a meeting</h2>
          <div className="workspace-host-tools">
            {hostTools.map(({ icon: Icon, title, detail, activate }) => <button key={title} type="button" disabled={createBusy} onClick={activate} aria-label={title}>
              <span className="workspace-tool-icon"><Icon size={21} /></span>
              <span><strong>{title}</strong><small>{detail}</small></span>
              <ChevronRight size={17} />
            </button>)}
          </div>
          {homeSection === 'host' && error && <p className="workspace-host-error form-error" role="alert">{error}</p>}
          <button className="workspace-host-link" onClick={onTeacher}>Open host workspace <ArrowRight size={15} /></button>
        </section>
      </div>
      {!isAndroidApp && <a className="workspace-download" href={`${API_BASE}/downloads/android/latest.apk`}>
        <span className="workspace-download-icon"><Smartphone size={21} /></span>
        <span><strong>Download Judo</strong><small>Android app</small></span>
        <Download className="workspace-download-arrow" size={20} />
      </a>}
    </main>
    <footer className="workspace-footer">
      <span>Created by</span>
      <a href="https://arnabmalakar.online" target="_blank" rel="noreferrer">ARNAB</a>
    </footer>
    <nav className="workspace-dock" aria-label="Classroom home">
      <button aria-current={homeSection === 'join' ? 'page' : undefined} onClick={() => selectSection('join')}><Video size={19} />Join</button>
      <button aria-current={homeSection === 'host' ? 'page' : undefined} onClick={() => selectSection('host')}><GraduationCap size={20} />Host</button>
    </nav>

    {modalType && <Dialog className="modal-card meet-create-modal" labelledBy="meet-create-title" onClose={() => setModalType(null)}><div className="modal-head"><div><span className="eyebrow">{modalType === 'schedule' ? 'PLAN AHEAD' : 'HOST WORKSPACE'}</span><h2 id="meet-create-title">{modalType === 'schedule' ? 'Schedule a meeting' : 'Create a meeting room'}</h2></div><button className="icon-button" onClick={() => setModalType(null)} aria-label="Close"><X size={19} /></button></div><form className="join-form" onSubmit={submitModal}><label htmlFor="new-meeting-title">Meeting title</label><input id="new-meeting-title" data-initial-focus maxLength={100} value={meetingTitle} onChange={(e) => setMeetingTitle(e.target.value)} placeholder="e.g. German A2 speaking practice" required /><label htmlFor="new-meeting-language">Meeting type</label><select id="new-meeting-language" value={language} onChange={(e) => setLanguage(e.target.value)}><option>German</option><option>English</option><option>French</option><option>Spanish</option><option>Other</option></select>{modalType === 'schedule' && <><label htmlFor="new-meeting-time">Date and time</label><input id="new-meeting-time" type="datetime-local" min={defaultDateTimeLocal()} value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} required /><p className="meet-modal-help">The meeting link is created now, so you can share it with students in advance.</p></>}{error && <div role="alert" className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setModalType(null)}>Cancel</button><button type="submit" className="button button-primary" disabled={createBusy}>{createBusy ? <span className="spinner" /> : <>{modalType === 'schedule' ? <CalendarClock size={16} /> : <GraduationCap size={16} />}{modalType === 'schedule' ? 'Schedule meeting' : 'Create meeting'} </>}</button></div></form><div className="meet-host-security"><ShieldCheck size={15} /> You’ll be the host and can manage the room.</div></Dialog>}

    {inviteRoom && <Dialog className="modal-card meet-invite-modal" labelledBy="invite-title" onClose={onCloseInvite}><button className="icon-button meet-invite-close" onClick={onCloseInvite} aria-label="Close"><X size={19} /></button><div className="meet-invite-success"><span><Check size={25} /></span></div><span className="eyebrow">MEETING CREATED</span><h2 id="invite-title">Your meeting is ready</h2><p className="meet-invite-description">Share the link to open Judo with the class code filled in.</p><div className="meet-invite-detail"><span>Meeting</span><strong>{inviteRoom.title}</strong><small>{inviteRoom.language}{inviteRoom.scheduledAt ? ` · ${new Date(inviteRoom.scheduledAt).toLocaleString()}` : ' · Ready to start'}</small></div><div className="meet-code-box"><span>MEETING ID</span><strong>{inviteRoom.code}</strong><button className="button button-outline button-small" onClick={() => copyText(inviteLink, setCopiedCode)}><Copy size={14} />{copiedCode ? 'Copied link' : 'Copy class link'}</button></div><button className="button button-primary button-wide" onClick={() => copyText(inviteLink, setCopied)}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Invitation link copied' : 'Copy invitation link'}</button><button className="button button-outline button-wide" onClick={() => onJoinCreated(inviteRoom.code)}><Video size={16} /> Join meeting now <ArrowRight size={15} /></button><p className="meet-invite-warning"><ShieldCheck size={14} /> You are the host. Keep the invite link private to your class.</p></Dialog>}
  </div>;
}
