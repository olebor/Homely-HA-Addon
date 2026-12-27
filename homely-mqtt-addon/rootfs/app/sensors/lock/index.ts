import * as state from './state';
import * as event from './event';
import * as door from './door';
import * as broken from './broken';
import * as autolock from './autolock';
import * as autorelocktime from './autorelocktime';
import * as soundvolume from './soundvolume';
import * as errorcode from './errorcode';

export default [
  state.sensor,
  event.sensor,
  door.sensor,
  broken.sensor,
  autolock.sensor,
  autorelocktime.sensor,
  soundvolume.sensor,
  errorcode.sensor,
];
