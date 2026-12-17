// Where aft's code is, and where its data is.
//   codeRoot: this checkout or install (src/, ui/, schemas/, node_modules/, package.json).
//   homeRoot: the data: platforms/, out/, auth/, .sessions/, .locks/, models/, .env. AFT_HOME moves it (the desktop app
//             sets it to a folder under %LOCALAPPDATA%, since an installed app can't write beside its code); unset, it is
//             the checkout, as it has always been.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const homeRoot = process.env.AFT_HOME ? path.resolve(process.env.AFT_HOME) : codeRoot;
