// Where the data directory is when nobody says otherwise. A file of its own because the language is read from there
// before anything else is loaded (language.ts).
import { homedir } from 'node:os';

export const DEFAULT_DATA_DIR = process.env.TH_DATA_DIR ?? `${homedir()}/.team-harness`;
