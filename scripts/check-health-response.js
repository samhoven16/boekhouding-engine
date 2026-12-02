'use strict';

const fs = require('fs');

function checkHealth(value) {
  return !!value && value.status === 'ok' && !!value.config && value.config.ok === true;
}

if (require.main === module) {
  try {
    if (!checkHealth(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')))) throw new Error('Unhealthy configuration');
    process.stdout.write('Licentieserver healthy\n');
  } catch (_) {
    process.stderr.write('Licentieserver health-check mislukt\n');
    process.exitCode = 1;
  }
}

module.exports = { checkHealth };
