// paths.js — where sembl keeps its icon library.
//
// $SEMBL_ICONS wins, then the XDG-style default. The legacy path is still
// honoured so an existing library keeps working without being moved.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const XDG = process.env.XDG_DATA_HOME || join(homedir(), '.local/share');
const DEFAULT = join(XDG, 'sembl/icons');
const LEGACY = join(XDG, 'joes/icons');

export const ICON_DIR = process.env.SEMBL_ICONS
  || (existsSync(DEFAULT) ? DEFAULT : existsSync(LEGACY) ? LEGACY : DEFAULT);
export const RASTER_DIR = join(ICON_DIR, 'raster');
export const MANIFEST_PATH = join(ICON_DIR, 'manifest.json');
