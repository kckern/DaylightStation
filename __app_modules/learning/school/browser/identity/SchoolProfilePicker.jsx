import { useState } from 'react';
import ProfileAvatar from '../../../../../frontend/src/lib/identity/ProfileAvatar.jsx';
import { columnsForCount, paginatePlayers } from '../../../../../frontend/src/lib/identity/profilePickerLayout.js';
import { hasFamilyContext, resolveUserDisplayName } from '#frontend/lib/userDisplayName.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolDialogFrame } from '../portal/SchoolDialogFrame.jsx';
import { useSchoolDialogTimeout } from '../portal/useSchoolDialogTimeout.js';
import './SchoolProfilePicker.scss';

const TIMEOUT_MS = 30_000;

export default function SchoolProfilePicker({ users, activeId, onPick, onDismiss, onGuest }) {
  const pages = paginatePlayers(users);
  const [page, setPage] = useState(() => Math.max(0, pages.findIndex(group => group.some(user => user.id === activeId))));
  const current = Math.min(page, Math.max(0, pages.length - 1));
  const profiles = pages[current] ?? [];
  const familyContext = hasFamilyContext(users);
  const { secondsLeft, reset } = useSchoolDialogTimeout(TIMEOUT_MS, onDismiss);

  return (
    <SchoolDialogFrame className="school-profile-picker" title="Who’s here?" closeLabel="Close" onClose={onDismiss}
      dismissOnBackdrop onActivity={reset}
      actions={<>
        {secondsLeft <= 10 && (
          <p className="school-profile-picker__countdown">Closing in {secondsLeft}s without switching profiles.</p>
        )}
        {pages.length > 1 && (
          <div className="school-profile-picker__pages" aria-label="Profile pages" role="group">
            <SchoolButton variant="secondary" density="compact" aria-disabled={current === 0 || undefined}
              onClick={() => { if (current > 0) setPage(current - 1); }}>Previous</SchoolButton>
            <span role="status">Page {current + 1} of {pages.length}</span>
            <SchoolButton variant="secondary" density="compact" aria-disabled={current >= pages.length - 1 || undefined}
              onClick={() => { if (current < pages.length - 1) setPage(current + 1); }}>Next</SchoolButton>
          </div>
        )}
        <SchoolButton variant="secondary" density="compact" onClick={onGuest}>Just practicing? Continue as guest</SchoolButton>
      </>}>
      {profiles.length > 0 ? (
        <ul role="list" className="school-profile-picker__profiles" style={{ '--profile-columns': columnsForCount(profiles.length) }}>
          {profiles.map(user => (
            <li key={user.id}>
              <SchoolButton variant="secondary" density="compact" className="school-profile-picker__profile"
                aria-pressed={activeId ? user.id === activeId : undefined} onClick={() => onPick(user.id)}>
                <span aria-hidden="true"><ProfileAvatar id={user.id} name={user.name} showInitialsWhileLoading /></span>
                <span>{resolveUserDisplayName(user, { familyContext }).displayName}</span>
              </SchoolButton>
            </li>
          ))}
        </ul>
      ) : <p className="school-profile-picker__empty">No profiles are available.</p>}
    </SchoolDialogFrame>
  );
}
