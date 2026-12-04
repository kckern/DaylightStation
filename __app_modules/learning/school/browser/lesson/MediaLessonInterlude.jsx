import { useEffect, useRef } from 'react';
import { getActionBus } from '../../../../../__capabilities/screen-host/browser/input.mjs';
import ProfileAvatar from '../../../../../frontend/src/lib/identity/ProfileAvatar.jsx';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolSurfaceProvider } from '../portal/SchoolSurface.jsx';
import './MediaLessonScreen.scss';

export default function MediaLessonInterlude({ view, lessonCelebration, learner, title, notice, onDismissNotice }) {
  const name = learner?.name || learner?.displayName;
  const showInterlude = view === 'open' || lessonCelebration;
  const canDismissNotice = Boolean(notice && onDismissNotice && (view === 'idle' || view === 'done'));
  const dismissRef = useRef(null);
  useEffect(() => {
    const button = dismissRef.current;
    if (canDismissNotice && button && button.ownerDocument.activeElement === button.ownerDocument.body) {
      button.focus({ preventScroll: true });
    }
  }, [canDismissNotice]);
  useEffect(() => {
    if (!canDismissNotice) return undefined;
    return getActionBus().capture(['select'], () => {
      const button = dismissRef.current;
      if (!button || button.ownerDocument.activeElement !== button) return false;
      button.click();
      return true;
    });
  }, [canDismissNotice]);
  const NoticeHeading = showInterlude ? 'h2' : 'h1';
  return (
    <div className={`media-lesson-layer${view === 'idle' ? ' media-lesson-layer--notice' : ''}`}>
      <SchoolSurfaceProvider surfaceId="lesson" density="touch">
        <div className={`media-lesson media-lesson--${view}`} data-testid="media-lesson" data-view={view}>
          <SchoolActivityFrame layout="focus" className="media-lesson__frame">
            {notice && <div className={`media-lesson__notice media-lesson__notice--${notice.tone}`}
              data-testid="media-lesson-notice">
              <div className="media-lesson__notice-copy" role="status">
                <NoticeHeading>{notice.title}</NoticeHeading>
                {notice.detail && <p>{notice.detail}</p>}
              </div>
              {canDismissNotice && <SchoolButton ref={dismissRef} variant="secondary" density="compact" onClick={onDismissNotice}>Dismiss</SchoolButton>}
            </div>}
            {showInterlude && <div className="media-lesson__interlude"
              data-testid={lessonCelebration ? 'media-lesson-celebrate' : 'media-lesson-curtain'}>
              {(name || learner?.id) && <ProfileAvatar id={learner?.id} name={name || learner?.id} size={256} />}
              <div className="media-lesson__heading">
                {name && <p className="media-lesson__name">{name}</p>}
                <div className="media-lesson__state" role="status">
                  <h1>{lessonCelebration ? 'Lesson finished' : title || 'Opening your lesson…'}</h1>
                  {title && <p className="media-lesson__hint">
                    {lessonCelebration ? title : 'Starting your lesson…'}
                  </p>}
                </div>
              </div>
            </div>}
          </SchoolActivityFrame>
        </div>
      </SchoolSurfaceProvider>
    </div>
  );
}
