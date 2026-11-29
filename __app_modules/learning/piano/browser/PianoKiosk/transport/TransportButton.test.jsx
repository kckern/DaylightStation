import { fileURLToPath } from 'url';
import * as sass from 'sass';
import { render, fireEvent, screen } from '@testing-library/react';
import TransportButton from './TransportButton.jsx';

// jsdom computes no layout, but it does cascade stylesheet declarations into
// getComputedStyle. Compile the real sheet once and inject it, so the size
// contracts below are read off the rendered button, not regexed out of source.
let transportCss;
function withTransportStyles() {
  transportCss ??= sass.compile(fileURLToPath(new URL('./Transport.scss', import.meta.url))).css;
  const style = document.createElement('style');
  style.textContent = transportCss;
  document.head.appendChild(style);
  return () => style.remove();
}

describe('TransportButton', () => {
  it('renders an icon-only button with its aria-label and fires onPress', () => {
    const onPress = vi.fn();
    render(<TransportButton icon="play" ariaLabel="Play" onPress={onPress} />);
    const btn = screen.getByRole('button', { name: 'Play' });
    expect(btn.querySelector('.piano-icon')).not.toBeNull();
    fireEvent.click(btn);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('row layout keeps the hint out of the name and wires it as the description', () => {
    render(<TransportButton layout="row" icon="settings" label="Diagnostics" hint="See what the keys are sending" trailing="chevron-right" onPress={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Diagnostics' });
    expect(btn).toHaveClass('piano-tbtn--row');
    expect(btn).toHaveAccessibleDescription('See what the keys are sending');
    expect(btn.querySelector('.piano-tbtn__trail')).not.toBeNull();
  });

  it('renders a text label and emphasis/state classes', () => {
    render(<TransportButton label="Key +2" emphasis="primary" on onPress={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Key +2' });
    expect(btn.className).toContain('piano-tbtn--primary');
    expect(btn.className).toContain('is-on');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
  });

  it('disabled blocks onPress', () => {
    const onPress = vi.fn();
    render(<TransportButton label="Tempo" disabled onPress={onPress} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tempo' }));
    expect(onPress).not.toHaveBeenCalled();
  });

  it('labelFirst renders the label span before the icon (default is icon-first)', () => {
    render(<TransportButton icon="play" label="15" ariaLabel="Forward 15 seconds" labelFirst onPress={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Forward 15 seconds' });
    expect(btn.firstElementChild.className).toContain('piano-tbtn__label');
  });

  it('renders at the 48px (3rem) kiosk touch floor', () => {
    const removeStyles = withTransportStyles();
    try {
      render(<TransportButton icon="play" ariaLabel="Play" onPress={() => {}} />);
      const style = getComputedStyle(screen.getByRole('button', { name: 'Play' }));
      expect(style.minHeight).toBe('48px');
      expect(style.minWidth).toBe('48px');
    } finally {
      removeStyles();
    }
  });

  it('applies tile and rail layout modifiers and the danger emphasis', () => {
    const { rerender } = render(<TransportButton icon="close" label="Reboot" layout="tile" emphasis="danger" onPress={() => {}} />);
    const button = screen.getByRole('button', { name: 'Reboot' });
    expect(button).toHaveClass('piano-tbtn--tile');
    expect(button).toHaveClass('piano-tbtn--danger');
    rerender(<TransportButton icon="close" label="Pianos" layout="rail" onPress={() => {}} />);
    expect(screen.getByRole('button', { name: 'Pianos' })).toHaveClass('piano-tbtn--rail');
  });
  it('renders illustration art in place of the icon when art is given', () => {
    const { rerender } = render(<TransportButton icon="piano" label="Grand" art="/x/upright-piano.svg" layout="tile" onPress={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Grand' });
    const img = btn.querySelector('img.piano-tbtn__art');
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('src', '/x/upright-piano.svg');
    expect(img).toHaveAttribute('alt', '');
    expect(img).toHaveAttribute('draggable', 'false');
    expect(btn.querySelector('.piano-icon')).toBeNull();
    rerender(<TransportButton icon="piano" label="Grand" layout="tile" onPress={() => {}} />);
    expect(btn.querySelector('.piano-tbtn__art')).toBeNull();
    expect(btn.querySelector('.piano-icon')).not.toBeNull();
  });

  it('sizes the art per layout and never crops it', () => {
    const removeStyles = withTransportStyles();
    try {
      const { rerender } = render(<TransportButton icon="piano" label="Grand" art="/x/a.svg" layout="tile" onPress={() => {}} />);
      const art = () => screen.getByRole('button', { name: 'Grand' }).querySelector('img.piano-tbtn__art');
      expect(getComputedStyle(art()).objectFit).toBe('contain');
      expect(getComputedStyle(art()).width).toBe('51.2px');
      rerender(<TransportButton icon="piano" label="Grand" art="/x/a.svg" layout="rail" onPress={() => {}} />);
      expect(getComputedStyle(art()).width).toBe('32px');
      expect(getComputedStyle(art()).objectFit).toBe('contain');
    } finally {
      removeStyles();
    }
  });

  it('falls back to the icon when the art fails to load', () => {
    render(<TransportButton icon="piano" label="Grand" art="/x/missing.svg" layout="tile" onPress={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Grand' });
    const img = btn.querySelector('img.piano-tbtn__art');
    expect(img).toHaveAttribute('decoding', 'async');
    fireEvent.error(img);
    expect(btn.querySelector('.piano-tbtn__art')).toBeNull();
    expect(btn.querySelector('.piano-icon')).not.toBeNull();
  });
});
