// Structured JSON logs. Never log passwords or full kudos messages.
function log(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console.log(JSON.stringify({ time: new Date().toISOString(), level, event, ...details }));
}

module.exports = {
  info: (event, details) => log('info', event, details),
  warn: (event, details) => log('warn', event, details),
  error: (event, details) => log('error', event, details),
};
