/* The JavaScriptCore half of check_plays.py: the play reader from
   static/app.js, run over a list of events.

   jsc check_plays.js -- <repo dir> <events.json>

   Prints {event: {known, moves: [[move, sentence]]}}. A move's sentence is ""
   where the reader says nothing ("3-3", no advance) and null where it can't
   read the move. app.js is loaded up to its boot section, which is the part
   that touches the page; the stubs cover what the rest reads at load. */
'use strict';

const [dir, eventsFile] = arguments;
const stub = () => ({ innerHTML: '', classList: { toggle() {}, add() {}, remove() {} },
                      addEventListener() {}, getAttribute() { return null; } });
globalThis.document = { getElementById: stub, querySelectorAll: () => [] };
globalThis.window = { scrollTo() {}, addEventListener() {} };
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
globalThis.location = { hash: '', replace() {} };

const src = readFile(dir + '/static/app.js');
const cut = src.indexOf('// --------------------------------------------------------------------- boot');
if (cut < 0) throw new Error('no boot marker in static/app.js');
const R = new Function(src.slice(0, cut) + '\nreturn { describePlay, describeAdvances };')();

const out = {};
for (const ev of JSON.parse(readFile(eventsFile))) {
  const clean = ev.replace(/[!?#]/g, '');
  const dot = clean.indexOf('.');
  const moves = dot < 0 ? [] : clean.slice(dot + 1).split(';').map(m => {
    const said = R.describeAdvances(m);
    return [m, said === null ? null : said.length ? said[0] : ''];
  });
  out[ev] = { known: R.describePlay(ev).known, moves };
}
print(JSON.stringify(out));
