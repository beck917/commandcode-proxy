import { INTEGRATION_ID, NATIVE_RESPONSES, PROVIDER_ID } from './protocol.mjs';

export async function discoverModels(base, credential) {
  try {
    const response = await fetch(base + '/v1/models', {
      headers: credential ? { authorization: 'Bearer ' + credential.key } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return [];
    const body = await response.json();
    return Array.isArray(body.data) ? body.data
      .filter(row => typeof row?.id === 'string' && /^[a-z0-9_.:/-]{1,180}$/i.test(row.id))
      .map(row => ({ id: row.id, name: row.id })) : [];
  } catch {
    return [];
  }
}

export function registerProvider(editor, base, catalog) {
  editor.update(PROVIDER_ID, provider => {
    provider.name = 'Command Code (Go Proxy)';
    provider.integrationID = INTEGRATION_ID;
    provider.package = NATIVE_RESPONSES;
    provider.settings = { baseURL: base + '/v1', provider: PROVIDER_ID };
  });

  const source = editor.get(INTEGRATION_ID)?.models;
  const list = new Map(catalog.map(row => [row.id, row]));
  for (const model of source?.values() ?? []) {
    if (!model.type || model.type === 'chat') list.set(model.id, model);
  }
  for (const [id, model] of list) {
    editor.models.update(PROVIDER_ID, id, draft => {
      draft.name = model.name;
      draft.modelID = model.modelID ?? id;
      if (model.capabilities) draft.capabilities = { ...model.capabilities, freeform: undefined };
      if (model.limit) draft.limit = { ...model.limit };
      if (model.time) draft.time = { ...model.time };
      if (model.status) draft.status = model.status;
    });
  }
}
