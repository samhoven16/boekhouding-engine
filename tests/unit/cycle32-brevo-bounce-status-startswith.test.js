/** Bounce changes delivery state, never paid licence state. Runtime coverage lives in m2-unsubscribe-licentie-niet-breken.test.js. */
'use strict';
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.resolve(__dirname, '../../licence-server/Code.gs'), 'utf8');
test('hard and soft bounce events remain recognized without entitlement writes', () => {
  const start = src.indexOf('function verwerkBrevoBounce_(');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
  expect(body).toContain("['hard_bounce', 'invalid_email', 'blocked']");
  expect(body).toContain("['soft_bounce', 'deferred']");
  expect(body).not.toContain(".setValue('Bounce')");
});
