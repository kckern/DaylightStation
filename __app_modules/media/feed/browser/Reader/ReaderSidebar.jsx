import { useState, useMemo, useEffect } from 'react';
import { Button } from '@/lib/ui/Button.jsx';

/**
 * Sidebar with collapsible categories and feed filter toggles.
 * @param {Object} props
 * @param {Array} props.feeds - [{id, title, categories: [{id, label}]}]
 * @param {boolean} props.loaded - whether the subscription read succeeded
 * @param {Set} props.activeFeeds - set of selected feed IDs (empty = show all)
 * @param {Function} props.onToggleFeed - (feedId, multiSelect) => void
 * @param {Function} props.onToggleCategory - (feedIds, multiSelect) => void
 * @param {Function} props.onClearFilters - () => void
 */
export default function ReaderSidebar({ feeds, loaded, activeFeeds, onToggleFeed, onToggleCategory, onClearFilters }) {
  const [collapsed, setCollapsed] = useState({});
  const [initialized, setInitialized] = useState(false);

  // Collapse all categories once feeds load
  useEffect(() => {
    if (feeds.length > 0 && !initialized) {
      const init = {};
      for (const feed of feeds) {
        const cat = feed.categories?.[0]?.label || 'Uncategorized';
        init[cat] = true;
      }
      setCollapsed(init);
      setInitialized(true);
    }
  }, [feeds, initialized]);

  // Group feeds by category label
  const grouped = useMemo(() => {
    const map = new Map();
    for (const feed of feeds) {
      const catLabel = feed.categories?.[0]?.label || 'Uncategorized';
      if (!map.has(catLabel)) map.set(catLabel, []);
      map.get(catLabel).push(feed);
    }
    // Sort categories alphabetically, Uncategorized last
    return [...map.entries()].sort((a, b) => {
      if (a[0] === 'Uncategorized') return 1;
      if (b[0] === 'Uncategorized') return -1;
      return a[0].localeCompare(b[0]);
    });
  }, [feeds]);

  const toggleCollapse = (cat) => {
    setCollapsed(prev => ({ ...prev, [cat]: !prev[cat] }));
  };

  const handleFeedClick = (feedId) => {
    onToggleFeed(feedId, true);
  };

  const handleCategoryClick = (catFeeds) => {
    const feedIds = catFeeds.map(f => f.id);
    onToggleCategory(feedIds, true);
  };

  const categoryPressState = (catFeeds) => {
    const activeCount = catFeeds.filter(feed => activeFeeds.has(feed.id)).length;
    if (activeCount === 0) return false;
    return activeCount === catFeeds.length ? true : 'mixed';
  };

  return (
    <div className="reader-sidebar">
      <h4 className="reader-sidebar-title">Feeds</h4>
      {activeFeeds.size > 0 && (
        <Button bare className="reader-view-all" onClick={onClearFilters}>View All</Button>
      )}
      {grouped.map(([category, catFeeds]) => {
        const pressed = categoryPressState(catFeeds);
        return (
          <div key={category} className="reader-category">
            <div className={`reader-category-header ${pressed === true ? 'active' : ''}`}>
              <Button bare
                type="button"
                className={`reader-category-arrow ${collapsed[category] ? 'collapsed' : ''}`}
                onClick={() => toggleCollapse(category)}
                aria-expanded={!collapsed[category]}
                aria-label={`${collapsed[category] ? 'Expand' : 'Collapse'} ${category}`}
              >▾</Button>
              <Button bare
                type="button"
                className="reader-category-label"
                onClick={() => handleCategoryClick(catFeeds)}
                aria-pressed={pressed}
              >{category}</Button>
            </div>
            {!collapsed[category] && catFeeds.map(feed => (
              <Button bare
                key={feed.id}
                className={`reader-feed-item ${activeFeeds.has(feed.id) ? 'active' : ''}`}
                onClick={() => handleFeedClick(feed.id)}
                aria-pressed={activeFeeds.has(feed.id)}
              >
                <span aria-hidden="true">{activeFeeds.has(feed.id) ? '✓' : '○'}</span> {feed.title}
              </Button>
            ))}
          </div>
        );
      })}
      {loaded && feeds.length === 0 && (
        <div className="reader-empty">No feeds found</div>
      )}
    </div>
  );
}
