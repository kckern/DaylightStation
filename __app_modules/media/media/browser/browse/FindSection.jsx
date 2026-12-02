// browse/FindSection.jsx
// Find (job 4): the library's main areas as tiles, from the media config's
// search scopes (browse/findAreas.js). Search itself stays in the header; a
// tile opens its area in Browse, or the search narrowed to it. The areas are
// a short fixed set, so they wrap rather than run sideways. The household's
// favourites follow as small fixed shortcuts (one line, See all).
import React, { useContext } from 'react';
import { Title, UnstyledButton } from '@mantine/core';
import { IconBook, IconFolder, IconMovie, IconMusic, IconPhoto, IconLayoutGrid } from '@tabler/icons-react';
import { useNav } from "../shell/NavProvider.jsx";
import { SearchLauncherContext } from "../shell/SearchLauncherContext.js";
import mediaLog from "../logging/mediaLog.js";

const ICONS = { video: IconMovie, music: IconMusic, book: IconBook, books: IconBook, photo: IconPhoto };

/**
 * @param {Object} props
 * @param {Array<{key, label, icon, action}>} props.areas
 * @param {React.ReactNode} [props.children] - what follows the areas (favourites)
 */
export function FindSection({ areas, children = null }) {
  const { push, goToArea } = useNav();
  const launcher = useContext(SearchLauncherContext);
  const open = (area, position) => {
    mediaLog.homeFindOpened({ area: area.key, kind: area.action.kind, position });
    if (area.action.kind === 'browse') push('browse', { path: area.action.path, label: area.action.label });
    else if (launcher?.openSearchIn) launcher.openSearchIn(area.action.scopeKey);
    else goToArea('browse');
  };
  return (
    <section className="home-row home-row--find" data-testid="home-row-find" aria-labelledby="home-find-heading">
      <div className="home-row-head">
        <Title order={2} className="home-row-title" id="home-find-heading">Find</Title>
      </div>
      <ul className="home-find-areas">
        {areas.map((area, position) => {
          const Icon = ICONS[area.icon] ?? IconFolder;
          return (
            <li key={area.key}>
              <UnstyledButton className="home-find-area" data-testid={`home-find-${area.key}`} onClick={() => open(area, position)}>
                <Icon size={22} aria-hidden />
                <span>{area.label}</span>
              </UnstyledButton>
            </li>
          );
        })}
        <li>
          <UnstyledButton className="home-find-area home-find-area--all" data-testid="home-browse"
            onClick={() => { mediaLog.homeFindOpened({ area: 'browse', kind: 'browse', position: areas.length }); goToArea('browse'); }}>
            <IconLayoutGrid size={22} aria-hidden />
            <span>Browse everything</span>
          </UnstyledButton>
        </li>
      </ul>
      {children}
    </section>
  );
}

export default FindSection;
