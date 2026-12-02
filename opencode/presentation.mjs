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
