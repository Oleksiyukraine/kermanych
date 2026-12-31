// The install commands the messages name. They come from core's one table (machine-tools.ts), so
// no locale repeats them.
import { toolInstall } from '@kermanych/core';

// As vue-i18n literals (`{'…'}`): a bare `|` in a message separates its plural forms.
const { command, url } = toolInstall('omp');
export const OMP_INSTALL = { command: `{'${command}'}`, url: `{'${url}'}` };
