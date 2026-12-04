import { SchoolButton } from '../portal/SchoolButton.jsx';

export default function MaterialLoadRecovery({ target, retrying, onRetry }) {
  return (
    <div className="school-material-detail__recovery">
      <p role={retrying ? 'status' : 'alert'}>
        {retrying ? `Checking ${target}…` : `Couldn’t load ${target}.`}
      </p>
      <SchoolButton variant="secondary" density="compact" aria-disabled={retrying || undefined} onClick={() => {
        if (!retrying) onRetry();
      }}>Try again</SchoolButton>
    </div>
  );
}
