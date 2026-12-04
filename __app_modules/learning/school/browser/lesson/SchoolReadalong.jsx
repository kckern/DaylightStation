import { ReadalongPlaylistPlayer } from '../../../../../__capabilities/playback/browser/readalong.mjs';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import './SchoolReadalong.scss';

function renderReadalong({ title, chapters, chapterPicker, stage, controls, exit, finish }) {
  return <SchoolActivityFrame
    layout="media"
    className="school-readalong"
    title={title}
    onBack={finish === 'code' || finish === 'unavailable' ? null : exit}
    progress={!finish && chapters && <div className="school-readalong__chapters">
      {chapters}
      {chapterPicker}
    </div>}
    actions={finish ? null : controls}
  >
    {stage}
  </SchoolActivityFrame>;
}

export default function SchoolReadalong(props) {
  return <ReadalongPlaylistPlayer {...props} renderLayout={renderReadalong} />;
}
