import { SchoolButton } from '../portal/SchoolButton.jsx';
/** Shared transport for the persistent audio bar and the video overlay. */
import { useId, useRef, useState } from 'react';
import Icon from "../home/icons/Icon.jsx";

const fmt = (s) => {
  const v = Number.isFinite(s) && s > 0 ? Math.floor(s) : 0;
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  const sec = v % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
};

export default function SchoolPlayerChrome({
  variant = 'audio',
  isPlaying, currentTime, duration, volume,
  onToggle, onSeek, onSkip, onPrev, onNext, onSetVolume, onExit,
  hasPrev = false, hasNext = false,
  onActivity,
}) {
  const volumeId = useId();
  const volumeButton = useRef(null);
  const [volOpen, setVolOpen] = useState(false);
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const position = dur && Number.isFinite(currentTime) ? Math.max(0, Math.min(dur, currentTime)) : 0;
  const pct = dur ? position / dur * 100 : 0;

  const act = (fn) => (e) => { e.stopPropagation(); onActivity?.(); fn?.(); };

  const transport = (
    <div className="school-chrome__transport" role="group" aria-label="Playback">
      <SchoolButton variant="plain" type="button" className="school-chrome__btn" onClick={act(onPrev)} disabled={!hasPrev} aria-label="Restart, or previous chapter"><Icon name="prev" /></SchoolButton>
      <SchoolButton variant="plain" type="button" className="school-chrome__btn school-chrome__btn--skip" onClick={act(() => onSkip(-15))} aria-label="Back 15 seconds"><Icon name="rewind" /><span aria-hidden="true">15</span></SchoolButton>
      <SchoolButton variant="plain" type="button" className="school-chrome__btn school-chrome__btn--play" onClick={act(onToggle)} aria-label={isPlaying ? 'Pause' : 'Play'}>
        <Icon name={isPlaying ? 'pause' : 'play'} />
      </SchoolButton>
      <SchoolButton variant="plain" type="button" className="school-chrome__btn school-chrome__btn--skip" onClick={act(() => onSkip(15))} aria-label="Forward 15 seconds"><span aria-hidden="true">15</span><Icon name="forward" /></SchoolButton>
      <SchoolButton variant="plain" type="button" className="school-chrome__btn" onClick={act(onNext)} disabled={!hasNext} aria-label="Next chapter"><Icon name="next" /></SchoolButton>
    </div>
  );

  const volumeControl = (
    <div className="school-chrome__volume" onKeyDown={(event) => {
      if (event.key === 'Escape' && volOpen) {
        event.stopPropagation();
        setVolOpen(false);
        volumeButton.current?.focus();
      }
    }}>
      <SchoolButton ref={volumeButton} variant="plain" type="button" className={`school-chrome__btn${volOpen ? ' is-on' : ''}`} onClick={act(() => setVolOpen((o) => !o))} aria-label="Volume" aria-expanded={volOpen} aria-controls={volOpen ? volumeId : undefined}>
        <Icon name={volume === 0 ? 'volume-mute' : 'volume'} />
      </SchoolButton>
      {volOpen && (
        <div id={volumeId} className="school-chrome__volume-pop" role="group" aria-label="Volume level" onPointerDown={(e) => e.stopPropagation()}>
          {[0, 0.25, 0.5, 0.75, 1].map((v) => (
            <SchoolButton variant="plain"
              key={v}
              type="button"
              className={`school-chrome__vol-step${Math.abs(volume - v) < 0.13 ? ' is-active' : ''}`}
              onClick={act(() => onSetVolume(v))}
              aria-pressed={Math.abs(volume - v) < 0.13}
              aria-label={`Volume ${Math.round(v * 100)} percent`}
            >
              {Math.round(v * 100)}%
            </SchoolButton>
          ))}
        </div>
      )}
    </div>
  );

  const timeLabel = <span className="school-chrome__time">{fmt(currentTime)} / {fmt(dur)}</span>;

  return (
    <div className={`school-chrome school-chrome--${variant}`} onPointerDown={() => onActivity?.()}
      onFocusCapture={(event) => { if (event.target.matches(':focus-visible')) onActivity?.(); }}
    >
      {/* Progress numbers ride centered just above the seek bar (both media). */}
      <div className="school-chrome__time-float">{timeLabel}</div>
      <input type="range" className="school-chrome__bar"
        aria-label="Playback position" aria-valuetext={`${fmt(position)} of ${fmt(dur)}`}
        min={0} max={dur} step={0.25} value={position} disabled={!dur}
        style={{ '--school-chrome-progress': `${pct}%` }}
        onChange={(event) => {
          onActivity?.();
          onSeek(Number(event.target.value));
        }}
      />
      <div className="school-chrome__row">
        {volumeControl}
        {transport}
        <SchoolButton variant="plain" type="button" className="school-chrome__btn school-chrome__btn--exit" onClick={act(onExit)} aria-label="Exit"><Icon name="close" /></SchoolButton>
      </div>
    </div>
  );
}
