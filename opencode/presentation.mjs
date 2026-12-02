const token = value => Number.isFinite(value) && value >= 0 ? value : 0;

export function sessionCache(messages, providerID) {
  const latest = new Map();
  for (const message of messages) {
    if (message?.id && ['assistant', 'compaction'].includes(message.type)) latest.set(message.id, message);
  }
  const totals = { input: 0, output: 0, reasoning: 0, read: 0, write: 0, hitRate: undefined, count: 0 };
  for (const { model, tokens } of latest.values()) {
    if (model?.providerID !== providerID || !tokens) continue;
    totals.input += token(tokens.input);
    totals.output += token(tokens.output);
    totals.reasoning += token(tokens.reasoning);
    totals.read += token(tokens.cache?.read);
    totals.write += token(tokens.cache?.write);
    totals.count++;
  }
  const total = totals.input + totals.read + totals.write;
  if (total > 0) totals.hitRate = totals.read / total;
  return totals;
}

const number = new Intl.NumberFormat('en-US');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function resetIn(resetAt, now) {
  if (!Number.isFinite(resetAt)) return '';
  const minutes = Math.max(0, Math.ceil((resetAt - now) / 60_000));
  if (minutes < 60) return minutes + 'm';
  const hours = Math.ceil(minutes / 60);
  return hours < 24 ? hours + 'h' : Math.ceil(hours / 24) + 'd';
}

export function usageRows(snapshot, cache, now = Date.now()) {
  const rows = [];
  const add = (text, tone = 'normal') => rows.push({ text, tone });
  const fields = snapshot?.fields ?? {};
  add('Command Code', 'heading');
  if (snapshot?.source) add('Connection: ' + snapshot.source, 'muted');
  if (!snapshot) add('Loading account usage…', 'muted');
  else if (snapshot.state === 'disconnected') add('Connect Command Code with /connect.', 'warning');
  else if (snapshot.state === 'unavailable') add('Account usage unavailable.', 'warning');
  else {
    add('Plan: ' + (fields.plan?.value ?? 'unavailable'));
    for (const [name, label] of [['fiveHour', '5-hour'], ['weekly', 'Weekly'], ['monthly', 'Monthly']]) {
      const field = fields[name];
      if (!field) {
        add(label + ': unavailable', 'muted');
        continue;
      }
      const { used, cap, resetAt } = field.value;
      add(label + ': ' + money.format(used) + ' / ' + (cap === undefined ? 'unavailable' : money.format(cap))
        + (field.stale ? ' (stale)' : ''), field.stale ? 'warning' : 'normal');
      if (cap > 0) {
        const filled = Math.round(Math.min(used / cap, 1) * 12);
        add('█'.repeat(filled) + '░'.repeat(12 - filled), used >= cap ? 'warning' : 'muted');
      }
      const reset = resetIn(resetAt ?? (name === 'monthly' ? snapshot.period?.end : undefined), now);
      if (reset) add((name === 'monthly' ? 'Renews in ' : 'Resets in ') + reset, 'muted');
    }
    add('Extra: ' + (fields.extra ? money.format(fields.extra.value) : 'unavailable')
      + (fields.extra?.stale ? ' (stale)' : ''), fields.extra?.stale ? 'warning' : 'normal');
    if (fields.totals) {
      const { requests, total, input, output, cost } = fields.totals.value;
      add('Account summary (current period)' + (fields.totals.stale ? ' (stale)' : ''), 'heading');
      if (requests !== undefined) add(number.format(requests) + ' requests', 'muted');
      if (total !== undefined) add(number.format(total) + ' tokens', 'muted');
      if (input !== undefined) add('Input ' + number.format(input), 'muted');
      if (output !== undefined) add('Output ' + number.format(output), 'muted');
      if (cost !== undefined) add('Cost ' + money.format(cost), 'muted');
    }
  }
  if (snapshot?.checkedAt) add('Updated ' + new Date(snapshot.checkedAt).toLocaleTimeString(), 'muted');
  if (cache) {
    add('Cache (loaded session messages)', 'heading');
    add(cache.hitRate === undefined ? 'Hit rate unavailable' : 'Hit rate ' + Math.round(100 * cache.hitRate) + '%');
    add('Read ' + number.format(cache.read) + '   Write ' + number.format(cache.write), 'muted');
    add('Input ' + number.format(cache.input) + '   Output ' + number.format(cache.output), 'muted');
    add('Reasoning ' + number.format(cache.reasoning), 'muted');
  }
  return rows;
}
