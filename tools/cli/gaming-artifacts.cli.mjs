#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { runCliEntry } from '../../__app_modules/games/party-games/cli/gaming-artifacts.cli.mjs';
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  runCliEntry();
}
