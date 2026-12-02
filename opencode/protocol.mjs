export const PROVIDER_ID = 'commandcode-proxy';
export const INTEGRATION_ID = 'commandcode';
export const NATIVE_RESPONSES = '@opencode/ai/providers/openai-compatible/responses';

const noArguments = { type: 'object', additionalProperties: false };
const object = { type: 'object' };
export const RPC = {
  id: PROVIDER_ID,
  events: {},
  methods: {
    usage: {
      input: { ...noArguments, properties: { force: { type: 'boolean' } } },
      output: object,
    },
    loginStart: { input: noArguments, output: object },
    loginStatus: { input: noArguments, output: object },
    loginCancel: { input: noArguments, output: object },
  },
};
