import { Component } from 'react';
import getLogger from "../../../../frontend/src/lib/logging/Logger.js";
import { Button } from '@/lib/ui/Button.jsx';

const log = getLogger().child({ app: 'feed', module: 'error-boundary' });

export default class FeedErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(previous) {
    if (this.state.error && previous.route !== this.props.route) this.setState({ error: null });
  }

  componentDidCatch(error, info) {
    log.error('feed.view.render_failed', {
      error: error?.message || String(error),
      componentStack: info?.componentStack,
    });
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <section className="feed-error" role="alert">
        <h1>This view couldn’t load</h1>
        <p>Your reading state is safe. Try the view again, or reload if the problem continues.</p>
        <div className="feed-error__actions">
          <Button bare type="button" onClick={() => this.setState({ error: null })}>Try again</Button>
          <Button bare type="button" onClick={() => window.location.reload()}>Reload Feed</Button>
        </div>
      </section>
    );
  }
}
