import { analyze } from './analyze.mjs';
import { compose } from './compose.mjs';
import { BrailleError } from './geometry.mjs';

function convert(image, opts) {
  return compose(analyze(image, opts), opts);
}

export { analyze, compose, convert, BrailleError };
