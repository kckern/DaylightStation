import { usePortalPageHeartbeat } from '../../__app_modules/learning/school/browser/page-evidence.mjs';
import React, { useEffect } from 'react';
import {SupervisionHost} from '../../__app_modules/household/supervision/browser/index.js';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Outlet, useParams, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
// Shared utility classes (.tabular-nums …) — every route needs them, so they
// load here rather than from any one app's stylesheet.
import './styles/utilities.scss';
import { installRootTokens } from './lib/theme/installRootTokens.js';
import { createAppTheme } from './lib/theme/createAppTheme.js';
import PhoneServiceAuth from './modules/Auth/PhoneServiceAuth.jsx';
import { OfficeRedirect, TVRedirect, SchoolDeepLinkRedirect, TeacherNextRedirect } from './routeRedirects.jsx';
import { WebSocketProvider } from './contexts/WebSocketContext.jsx';
import { useViewportContent } from './lib/hooks/useViewportContent.js';
import { SetupCheck } from './modules/Auth/PublicAuthContext.jsx';
import { BootSurface } from './lib/ui/BootSurface.jsx';
import { prefetchScreenConfig, screenIdFromPath } from './composition/screens/screenConfigPrefetch.js';
// Every route is its own chunk: a page downloads the app it shows, not all
// of them (the single bundle had grown past 11 MB). A long-lived tab whose
// chunk hashes rotate under it on a deploy is recovered by chunkReload.js.
const loadHomeApp = () => import("../../__app_modules/household/home/browser/kiosk.mjs");
const HomeApp = React.lazy(loadHomeApp);
const loadFinanceApp = () => import("../../__app_modules/money/finance/browser/kiosk.mjs");
const FinanceApp = React.lazy(loadFinanceApp);
const loadHealthApp = () => import("../../__app_modules/wellness/health/browser/kiosk.mjs");
const HealthApp = React.lazy(loadHealthApp);
const loadAutoApp = () => import("../../__app_modules/household/auto/browser/kiosk.mjs");
const AutoApp = React.lazy(loadAutoApp);
const loadLifeApp = () => import("../../__app_modules/personal/life/browser/kiosk.mjs");
const LifeApp = React.lazy(loadLifeApp);
const loadNotesApp = () => import("../../__app_modules/personal/notes/browser/NotesApp.jsx");
const NotesApp = React.lazy(loadNotesApp);
const loadFitnessApp = () => import("../../__app_modules/wellness/fitness/browser/kiosk.mjs");
const FitnessApp = React.lazy(loadFitnessApp);
const loadFeedApp = () => import("../../__app_modules/media/feed/browser/kiosk.mjs");
const FeedApp = React.lazy(loadFeedApp);
// One web game, full screen, outside Fitness (phones, TVs, browsers).
const loadGamePage = () => import("../../__app_modules/games/emulator/browser/standalone.mjs");
const GamePage = React.lazy(loadGamePage);
const loadAdminApp = () => import('./Apps/AdminApp.jsx');
const AdminApp = React.lazy(loadAdminApp);
const loadCallApp = () => import("../../__app_modules/household/homeline/browser/kiosk.mjs");
const CallApp = React.lazy(loadCallApp);
const loadMediaApp = () => import("../../__app_modules/media/media/browser/kiosk.mjs");
const MediaApp = React.lazy(loadMediaApp);
const loadLiveStreamApp = () => import("../../__app_modules/media/livestream/browser/kiosk.mjs");
const LiveStreamApp = React.lazy(loadLiveStreamApp);
const loadPianoApp = () => import('../../__app_modules/learning/piano/browser/kiosk.mjs');
const PianoApp = React.lazy(loadPianoApp);
const loadAppContainer = () => import('./modules/AppContainer/AppContainer.jsx');
const AppContainer = React.lazy(loadAppContainer);
const Blank = React.lazy(() => import('./modules/Blank/Blank.jsx'));
const FilterPoc = React.lazy(() => import('../../__app_modules/media/media/browser/debug.mjs'));
const SetupWizard = React.lazy(() => import('./modules/Auth/SetupWizard.jsx'));
const InviteAccept = React.lazy(() => import('./modules/Auth/InviteAccept.jsx'));
const PartyGamesHost = React.lazy(() => import("../../__app_modules/games/party-games/browser/host.mjs"));
const PartyGamesVerifier = React.lazy(() => import("../../__app_modules/games/party-games/browser/verifier.mjs"));
const loadScreenRenderer = () => import('./composition/screens/index.js');
const ScreenRenderer = React.lazy(() => loadScreenRenderer().then(module => ({ default: module.ScreenRenderer })));
// Start this page's chunk NOW, not once SetupCheck's auth request has
// answered and <Routes> first renders: the two then load side by side.
// React.lazy's later import() of the same module reuses this download.
const ROUTE_CHUNKS = [
  [/^\/health(\/|$)/, loadHealthApp], [/^\/fitness(\/|$)/, loadFitnessApp], [/^\/piano(\/|$)/, loadPianoApp],
  [/^\/screens?\//, loadScreenRenderer], [/^\/(budget|finances)$/, loadFinanceApp], [/^\/life(\/|$)/, loadLifeApp],
  [/^\/notes\/?$/, loadNotesApp], [/^\/auto(\/|$)/, loadAutoApp], [/^\/home$/, loadHomeApp], [/^\/media$/, loadMediaApp],
  [/^\/media\/channels\//, loadLiveStreamApp], [/^\/feed(\/|$)/, loadFeedApp], [/^\/call$/, loadCallApp],
  [/^\/(admin(\/|$)|$)/, loadAdminApp], [/^\/app\//, loadAppContainer], [/^\/games\/play\//, loadGamePage],
];
ROUTE_CHUNKS.find(([pattern]) => pattern.test(window.location.pathname))?.[1]().catch(() => { /* the route's own lazy import surfaces the failure (chunkReload.js) */ });
// A screen's config fetch starts here too, in parallel with the setup and
// supervision checks; ScreenRenderer takes it (useScreenConfig.js).
prefetchScreenConfig(window.location.pathname);
// Lazy: the teacher console is a parent's phone surface — its module and
// styles must not ride in the bundle every kiosk loads.
const TeacherConsole = React.lazy(() => import("./composition/school/teacher.jsx"));
const GamingApp = React.lazy(() => import('./Apps/GamingApp.jsx'));
const GamePresentationHarness = React.lazy(() => import('./dev/GamePresentationHarness/GamePresentationHarness.jsx'));
const DsGallery = React.lazy(() => import('./dev/DsGallery/DsGallery.jsx'));
const DecoderSwatches = React.lazy(() => import('./dev/DecoderSwatches/DecoderSwatches.jsx'));
const TeacherConsoleRoute = () => (
  <React.Suspense fallback={<div />}> <TeacherConsole /> </React.Suspense>
);
import { configurePlaybackLogger } from "../../__capabilities/playback/browser/contracts.mjs";
import { configureDaylightLogger, getDaylightLogger } from './lib/logging/singleton.js';
import { setupGlobalErrorHandlers } from './lib/logging/errorHandlers.js';
import { interceptConsole } from './lib/logging/consoleInterceptor.js';
import { installChunkReloadHandler } from './lib/chunkReload.js';

const getWebSocketUrl = () => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // With Vite proxy, WebSocket connects to same origin (proxy forwards /ws to backend)
  return `${protocol}//${window.location.host}/ws`;
};

// The design-system tokens on :root, before anything renders (see
// lib/theme/installRootTokens.js).
installRootTokens();

// Bootstrap DaylightLogger and expose a shared frontend logger
configureDaylightLogger({
  websocket: true,
  wsUrl: getWebSocketUrl(),
  context: {
    app: 'frontend'
  }
});
const frontendLogger = getDaylightLogger();
if (typeof window !== 'undefined') {
  window.DaylightLogger = frontendLogger;
}
frontendLogger.info('frontend-start', { path: window.location?.pathname });

// Auto-recover from stale lazy chunks after a deploy (registered before the
// logging error handlers so the reload wins the unhandledrejection race).
// Without this, a deploy that rotates asset hashes leaves any lazy import on a
// long-lived tab DOA in a blank Suspense. See lib/chunkReload.js.
installChunkReloadHandler();

// Set up global error handlers to capture uncaught errors and promise rejections
setupGlobalErrorHandlers();

// Intercept console methods to forward all console.log/warn/error calls to backend
interceptConsole({
  interceptLog: true,
  interceptInfo: true,
  interceptWarn: true,
  interceptError: true,
  interceptDebug: false // Off by default (too noisy)
});

// Enable playback logging via WebSocket
configurePlaybackLogger({
  websocket: {
    enabled: true,
    // Force playback logger to the same backend websocket endpoint used by the Daylight logger
    url: getWebSocketUrl()
  },
  forwardToDaylight: true,
  level: 'debug'
});

// Standalone /app/:appId route — renders a registered app directly without the TV shell.
// Used for testing and direct linking to specific apps (e.g. /app/weekly-review).
const AppDirectRoute = () => {
  const { appId, '*': appPath } = useParams();
  const navigate = useNavigate();
  return (
    <AppContainer
      open={{ app: appPath ? `${appId}/${appPath}` : appId }}
      clear={() => {
        if (window.history.length > 1) navigate(-1);
        else navigate('/');
      }}
    />
  );
};

/** Screens boot on black; every other route boots on the design-system background. */
const bootTone = pathname => (screenIdFromPath(pathname) ? 'screen' : 'app');

/** The boot surface for the gates above the routes (setup check, route chunk), for this path. */
function RouteBootSurface() {
  const { pathname } = useLocation();
  return <BootSurface tone={bootTone(pathname)} />;
}

/** One boundary covers nested app, screen, bank and native-game routes alike. */
function SupervisedRoutes({children}) {
  const {pathname}=useLocation();
  usePortalPageHeartbeat(pathname);
  const screen=pathname.match(/^\/screens?\/[^/]+/);
  const homeHref=screen?.[0]??(pathname.startsWith('/piano/')?pathname.split('/').slice(0,3).join('/'):pathname.startsWith('/fitness')?'/fitness':'/');
  return <SupervisionHost routePath={pathname} homeHref={homeHref} bootTone={bootTone(pathname)}>{children}</SupervisionHost>;
}

function edgeToEdgeViewport(content) {
  const directives = content.split(',').map(part => part.trim()).filter(part => part && !/^viewport-fit\s*=/i.test(part));
  return [...directives, 'viewport-fit=cover'].join(', ');
}

function BrowserAppViewport() {
  useViewportContent(edgeToEdgeViewport);
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-browser-app-viewport', '');
    return () => root.removeAttribute('data-browser-app-viewport');
  }, []);
  return <Outlet />;
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <MantineProvider theme={createAppTheme(null)} defaultColorScheme="dark">
  <BrowserRouter>
    <SetupCheck fallback={<RouteBootSurface />}>
      <React.Suspense fallback={<RouteBootSurface />}>
      <SupervisedRoutes>
      <Routes>
        <Route element={<BrowserAppViewport />}>
          <Route path="/" element={<Navigate to="/admin" replace />} />
          <Route path="/admin/*" element={<AdminApp />} />
          <Route path="/home" element={<PhoneServiceAuth><HomeApp /></PhoneServiceAuth>} />
          <Route path="/health" element={<PhoneServiceAuth><HealthApp /></PhoneServiceAuth>} />
          <Route path="/health/*" element={<PhoneServiceAuth><HealthApp /></PhoneServiceAuth>} />
          <Route path="/auto" element={<AutoApp />} />
          <Route path="/auto/*" element={<AutoApp />} />
          <Route path="/notes" element={<PhoneServiceAuth><NotesApp /></PhoneServiceAuth>} />
          <Route path="/life/*" element={<PhoneServiceAuth><LifeApp /></PhoneServiceAuth>} />
          <Route path="/feed/*" element={<FeedApp />} />
          <Route path="/media" element={<PhoneServiceAuth><MediaApp /></PhoneServiceAuth>} />
          <Route path="/budget" element={<FinanceApp />} />
          <Route path="/finances" element={<FinanceApp />} />
        </Route>
        <Route path="/office" element={<OfficeRedirect />} />
        <Route path="/office/*" element={<OfficeRedirect />} />
        {/* /school — first-class URL for the School app; AppDirectRoute serves it.
            The splat carries School's own deep-link segments (subject/…,
            library, material/…), which SchoolApp parses itself. */}
        <Route path="/school" element={<SchoolDeepLinkRedirect />} />
        {/* The teacher console is its OWN surface, not the school app — these
            static routes outrank the /school/* splat (v6 ranking), so the
            kids' shell never parses a /school/teacher URL. */}
        <Route path="/school/teacher" element={<TeacherConsoleRoute />} />
        <Route path="/school/teacher/*" element={<TeacherConsoleRoute />} />
        {/* Retired rollout alias — redirect, don't 404 (see routeRedirects.jsx). */}
        <Route path="/school/teacher-next" element={<TeacherNextRedirect />} />
        <Route path="/school/teacher-next/*" element={<TeacherNextRedirect />} />
        <Route path="/school/*" element={<SchoolDeepLinkRedirect />} />
        <Route path="/app/:appId/*" element={<AppDirectRoute />} />
        <Route path="/app/:appId" element={<AppDirectRoute />} />
        <Route path="/tv/*" element={<TVRedirect />} />
        <Route path="/tv" element={<TVRedirect />} />
        <Route path="/media/channels/*" element={<LiveStreamApp />} />
        <Route path="/fitness/*" element={<FitnessApp />} />
        {/* /games is reserved for browse. The page asks for sign-in itself when
            the server will not admit it (EmulatorAccessPolicy). */}
        <Route path="/games/play/:system/:game" element={<PhoneServiceAuth><GamePage /></PhoneServiceAuth>} />
        <Route path="/piano/*" element={<PianoApp />} />
        <Route path="/dev/gaming/*" element={<React.Suspense fallback={null}><GamingApp /></React.Suspense>} />
        <Route path="/dev/game-presentation-harness" element={<React.Suspense fallback={null}><GamePresentationHarness /></React.Suspense>} />
        <Route path="/dev/ds-gallery" element={<React.Suspense fallback={null}><DsGallery /></React.Suspense>} />
        <Route path="/dev/decoder-swatches" element={<React.Suspense fallback={null}><DecoderSwatches /></React.Suspense>} />
        {["/screen/:screenId/*", "/screens/:screenId/*", "/screen", "/screens"].map(p => <Route key={p} path={p} element={<WebSocketProvider><ScreenRenderer /></WebSocketProvider>} />)}
        {/* Host companion talks to the singleton wsService directly (auto-connects on
            first subscription) — no WebSocketProvider needed. Commands go out via HTTP. */}
        <Route path="/party-games/host/:sessionId" element={<PartyGamesHost />} />
        <Route path="/party-games/verify/:sessionId" element={<PartyGamesVerifier />} />
        <Route path="/setup" element={<SetupWizard onComplete={() => window.location.href = '/'} />} />
        <Route path="/invite/:token" element={<InviteAccept />} />
        <Route path="/filter-poc" element={<FilterPoc />} />
        {/* Deliberately ungated. Home Line is a tin can: no user provisioning,
            no sign-in, no identification. It is reachable only from the house
            network or over the VPN, and that is the access boundary. Whoever
            picks it up can talk into it. */}
        <Route path="/call" element={<CallApp />} />
        <Route path="*" element={<Blank />} />
      </Routes>
      </SupervisedRoutes>
      </React.Suspense>
    </SetupCheck>
  </BrowserRouter>
  </MantineProvider>,
);
