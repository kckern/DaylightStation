import { useEffect, useMemo, useRef, useState } from 'react';
import { useApiResource } from '@/lib/hooks/useApiResource.js';
import { TILE_SIZE, tileUrl, MAP_ATTRIBUTION, MAP_ATTRIBUTION_URL } from '@/lib/mapTiles.js';
import { Button } from '@/lib/ui/Button.jsx';
import './DayLocation.scss';

const WIDTH = 720;
const HEIGHT = 320;

function project({ latitude, longitude }, origin) {
  const degrees = ((longitude - origin.longitude + 540) % 360) - 180;
  const radians = Math.max(-85.051129, Math.min(85.051129, latitude)) * Math.PI / 180;
  return [(origin.longitude + degrees + 180) / 360, (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2];
}

function fitMap(routes, waypoints, zoom) {
  const points = [...routes.flat(), ...waypoints];
  const origin = points[0];
  const bounds = points.reduce(([left, right, top, bottom], point) => {
    const [x, y] = project(point, origin);
    return [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
  }, [Infinity, -Infinity, Infinity, -Infinity]);

  const [left, right, top, bottom] = bounds;
  const scale = zoom * Math.min(
    (WIDTH - 72) / Math.max(right - left, 1 / 2 ** 21),
    (HEIGHT - 72) / Math.max(bottom - top, 1 / 2 ** 21),
  );
  const offsetX = WIDTH / 2 - (left + right) / 2 * scale;
  const offsetY = HEIGHT / 2 - (top + bottom) / 2 * scale;
  const level = Math.max(0, Math.min(18, Math.round(Math.log2(scale / TILE_SIZE))));
  const count = 2 ** level;
  const size = scale / count;
  const tiles = [];
  for (let x = Math.floor(-offsetX / size); x < (WIDTH - offsetX) / size; x++) {
    for (let y = Math.max(0, Math.floor(-offsetY / size)); y < Math.min(count, (HEIGHT - offsetY) / size); y++) {
      tiles.push({ key: `${x}:${y}`, url: tileUrl(level, ((x % count) + count) % count, y),
        left: x * size + offsetX, top: y * size + offsetY, size });
    }
  }

  return {
    tiles,
    locate(point) {
      const [x, y] = project(point, origin);
      return [x * scale + offsetX, y * scale + offsetY];
    },
  };
}

function drawMap(canvas, routes, waypoints, locate) {
  const context = canvas.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, WIDTH, HEIGHT);
  const colors = getComputedStyle(canvas);
  const accent = colors.getPropertyValue('--ds-accent').trim() || 'steelblue';
  const marker = colors.getPropertyValue('--ds-text-high').trim() || 'black';
  const label = colors.getPropertyValue('--ds-surface').trim() || 'white';
  context.strokeStyle = accent;
  context.fillStyle = accent;
  context.lineWidth = 4;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const segment of routes) {
    if (!segment.length) continue;
    const [first, ...rest] = segment;
    context.beginPath();
    if (!rest.length) {
      context.arc(...locate(first), 3, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    context.moveTo(...locate(first));
    for (const point of rest) context.lineTo(...locate(point));
    context.stroke();
  }

  context.font = 'bold 12px system-ui';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  waypoints.forEach((point, index) => {
    const [x, y] = locate(point);
    context.beginPath();
    context.fillStyle = marker;
    context.arc(x, y, 11, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = label;
    context.fillText(String(index + 1), x, y);
  });
}

function MovementMap({ routes, waypoints }) {
  const canvas = useRef(null);
  const [zoom, setZoom] = useState(1);
  const view = useMemo(() => fitMap(routes, waypoints, zoom), [routes, waypoints, zoom]);
  useEffect(() => {
    drawMap(canvas.current, routes, waypoints, view.locate);
  }, [routes, waypoints, view]);
  return (
    <div className="life-day-map">
      <div className="life-day-map-tiles" aria-hidden="true">
        {view.tiles.map(tile => (
          <img key={tile.key} src={tile.url} alt="" draggable={false} style={{
            left: `${tile.left / WIDTH * 100}%`,
            top: `${tile.top / HEIGHT * 100}%`,
            width: `${tile.size / WIDTH * 100}%`,
            height: `${tile.size / HEIGHT * 100}%`,
          }} />
        ))}
      </div>
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label="Daily movement map" />
      <div className="life-day-map-controls">
        <Button density="compact" variant="secondary" onClick={() => setZoom(Math.max(1, zoom / 1.5))} disabled={zoom <= 1} aria-label="Zoom out">−</Button>
        <Button density="compact" variant="secondary" onClick={() => setZoom(Math.min(4, zoom * 1.5))} disabled={zoom >= 4} aria-label="Zoom in">+</Button>
      </div>
      <a className="life-day-map-attribution" href={MAP_ATTRIBUTION_URL}>{MAP_ATTRIBUTION}</a>
    </div>
  );
}

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return '<1 min';
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr ${minutes % 60} min` : `${minutes} min`;
}

export function DayLocation({ date, username }) {
  const path = username && `/api/v1/life/log/${encodeURIComponent(username)}/${encodeURIComponent(date)}/location`;
  const { data, loading, error, reload } = useApiResource(path, {
    label: 'location history', dedupe: false, retryTransient: false,
  });
  if (!path || [401, 403, 404].includes(error?.status)) return null;
  if (loading) return <p role="status">Loading location history…</p>;
  if (error) return <p>Location history unavailable. <Button density="compact" variant="secondary" onClick={reload}>Retry</Button></p>;
  if (!data) return null;

  const { routes, waypoints, mapUnavailable, timezone } = data;
  const hasMap = !mapUnavailable && (routes.some(segment => segment.length) || waypoints.length > 0);
  const arrival = new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: timezone });
  return (
    <section className="life-day-location" aria-label="Location history">
      <h2>Movement</h2>
      {hasMap && <MovementMap routes={routes} waypoints={waypoints} />}
      {mapUnavailable && <p>Movement map unavailable <Button density="compact" variant="secondary" onClick={reload}>Retry</Button></p>}
      {!mapUnavailable && !hasMap && <p>No movement recorded.</p>}
      {waypoints.length > 0 && (
        <>
          <h3>Places visited</h3>
          <ol>
            {waypoints.map((waypoint, index) => (
              <li key={`${waypoint.id}:${waypoint.arrivalAt}:${index}`}>
                <strong>{waypoint.placeName}</strong>{' '}
                <time dateTime={waypoint.arrivalAt}>{arrival.format(new Date(waypoint.arrivalAt))}</time>
                {' · '}{formatDuration(waypoint.durationSeconds)}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
