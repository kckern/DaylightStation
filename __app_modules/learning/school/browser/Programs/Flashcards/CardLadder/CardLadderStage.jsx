import { SchoolActivityFrame } from '../../../portal/SchoolActivityFrame.jsx';

export default function CardLadderStage({ children, actions }) {
  return <SchoolActivityFrame className="wl-workspace" actions={actions}>{children}</SchoolActivityFrame>;
}
