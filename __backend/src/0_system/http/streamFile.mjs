/**
 * Range-request aware file streaming helper.
 *
 * Handles the standard HTTP range-request dance (RFC 7233) for
 * audio/video seeking and sends the appropriate 206 / 200 response.
 *
 * @module infrastructure/http/streamFile
 */

import fs from 'node:fs';

const localFilePaths = new WeakMap();

/**
 * Create an opaque local-file resource.
 *
 * The absolute path stays inside the system layer. Adapters may return the
 * resource through an application port, while HTTP adapters retain access to
 * Express' native `sendFile` semantics through `sendLocalFileResource`.
 *
 * @param {string} filePath
 * @param {object} [options]
 * @param {string} [options.mimeType]
 * File existence is deliberately left to the eventual consumer. In particular,
 * Express `sendFile` must retain ownership of its original asynchronous error
 * and callback behavior if a file disappears between resolution and delivery.
 *
 * @returns {{size: number, mimeType: string, open: Function}}
 */
export function createLocalFileResource(filePath, { mimeType = 'application/octet-stream' } = {}) {
  const resource = Object.freeze({
    get size() { return fs.statSync(filePath).size; },
    mimeType,
    open(options) {
      return options === undefined
        ? fs.createReadStream(filePath)
        : fs.createReadStream(filePath, options);
    },
  });
  localFilePaths.set(resource, filePath);
  return resource;
}

/**
 * A local-file resource with its size and mtime read now (one stat), so
 * `streamMediaResourceWithRanges` emits ETag and Last-Modified for it and a
 * replaced file gets a new validator. Throws the stat error (ENOENT, EACCES).
 *
 * @param {string} filePath
 * @param {object} [options]
 * @param {string} [options.mimeType]
 * @returns {{size: number, mtimeMs: number, mimeType: string, open: Function}}
 */
export function statLocalFileResource(filePath, { mimeType = 'application/octet-stream' } = {}) {
  const { size, mtimeMs } = fs.statSync(filePath);
  const resource = Object.freeze({
    size,
    mtimeMs,
    mimeType,
    open(options) {
      return options === undefined
        ? fs.createReadStream(filePath)
        : fs.createReadStream(filePath, options);
    },
  });
  localFilePaths.set(resource, filePath);
  return resource;
}

/**
 * Send an opaque local-file resource with Express' exact `sendFile` behavior.
 *
 * This deliberately delegates range parsing, conditional requests, ETags,
 * Last-Modified, HEAD handling, and callback errors to Express rather than
 * approximating those wire semantics in application code.
 */
export function sendLocalFileResource(_req, res, resource, callback = undefined) {
  const filePath = localFilePaths.get(resource);
  if (!filePath) throw new TypeError('sendLocalFileResource requires an opaque local-file resource');
  return callback === undefined ? res.sendFile(filePath) : res.sendFile(filePath, callback);
}

/**
 * Stream an opaque media resource to an Express response, honouring Range headers.
 *
 * @param {import('express').Request}  req          - Express request (reads `range` header)
 * @param {import('express').Response} res          - Express response
 * @param {{size: number, mimeType: string, open: Function}} resource
 *   Storage-agnostic resource. `open({ start, end })` returns a readable stream.
 * @param {Object}                     [extraHeaders={}] - Additional headers merged into every response
 */
export function streamMediaResourceWithRanges(req, res, resource, extraHeaders = {}) {
  if (!resource || !Number.isFinite(resource.size) || typeof resource.open !== 'function') {
    throw new TypeError('streamMediaResourceWithRanges requires an opaque media resource');
  }

  // An SVG opened directly (not through <img>) is a document that would run its
  // scripts same-origin. Sandbox it: no scripts, nothing loaded from elsewhere.
  // And name its charset, so no byte-order mark or XML declaration can pick another.
  let contentType = resource.mimeType;
  if (isSvgMimeType(resource.mimeType)) {
    extraHeaders = { ...extraHeaders, 'Content-Security-Policy': SVG_CSP };
    contentType = 'image/svg+xml; charset=utf-8';
  }

  // A resource that knows its mtime gets validators, and a matching conditional
  // request is answered 304 with no body. Without these, a revalidating cache
  // policy would re-download the whole file every time.
  if (Number.isFinite(resource.mtimeMs)) {
    const etag = mediaResourceEtag(resource);
    const lastModified = new Date(Math.floor(resource.mtimeMs / 1000) * 1000);
    extraHeaders = { ...extraHeaders, ETag: etag, 'Last-Modified': lastModified.toUTCString() };
    if (isNotModified(req, etag, lastModified)) {
      res.writeHead(304, extraHeaders);
      res.end();
      return;
    }
  }

  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : resource.size - 1;
    const chunkSize = end - start + 1;

    res.writeHead(206, {
      ...extraHeaders,
      'Content-Range': `bytes ${start}-${end}/${resource.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });

    resource.open({ start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      ...extraHeaders,
      'Accept-Ranges': 'bytes',
      'Content-Length': resource.size,
      'Content-Type': contentType,
    });

    resource.open().pipe(res);
  }
}

/** CSP for every streamed SVG (generated sheet music posters among them). */
export const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

function isSvgMimeType(mimeType) {
  return typeof mimeType === 'string' && mimeType.trim().toLowerCase().startsWith('image/svg+xml');
}

/** Weak ETag from size + mtime: changes whenever the file is replaced. */
function mediaResourceEtag(resource) {
  return `W/"${resource.size.toString(16)}-${Math.floor(resource.mtimeMs).toString(16)}"`;
}

/** RFC 7232: If-None-Match wins; If-Modified-Since only when it is absent. */
function isNotModified(req, etag, lastModified) {
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch) {
    return ifNoneMatch.split(',').map((tag) => tag.trim()).some((tag) => tag === '*' || tag === etag);
  }
  const ifModifiedSince = Date.parse(req.headers['if-modified-since'] || '');
  return Number.isFinite(ifModifiedSince) && lastModified.getTime() <= ifModifiedSince;
}

/**
 * Legacy path-based entry point retained for existing API slices. New code
 * should resolve storage behind an application port and call
 * `streamMediaResourceWithRanges` with an opaque resource instead.
 */
export function streamFileWithRanges(req, res, filePath, contentType, extraHeaders = {}) {
  const stat = fs.statSync(filePath);
  return streamMediaResourceWithRanges(req, res, {
    size: stat.size,
    mimeType: contentType,
    open(options) {
      return options === undefined
        ? fs.createReadStream(filePath)
        : fs.createReadStream(filePath, options);
    },
  }, extraHeaders);
}
