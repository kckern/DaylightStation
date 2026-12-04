#!/usr/bin/env node
// Stable command entry; implementation belongs to its declared owner.
import { runCliEntry } from "../../__capabilities/playback/cli/talk-progress-ids.cli.mjs";
import path from 'node:path';
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) runCliEntry();
